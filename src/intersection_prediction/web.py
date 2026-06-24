from __future__ import annotations

import argparse
import copy
import json
import shutil
import threading
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from flask import Flask, jsonify, request, send_from_directory

from .config import ExperimentConfig
from .predict import predict_scene
from .runtime import load_checkpoint, resolve_device, write_json
from .train import train_experiment

PROJECT_ROOT = Path(__file__).resolve().parents[2]
WEB_ROOT = PROJECT_ROOT / "web"
WEB_OUTPUT_ROOT = PROJECT_ROOT / "outputs" / "web"
REGISTRY_PATH = WEB_OUTPUT_ROOT / "model_registry.json"
GLOBAL_BEST_PATH = WEB_OUTPUT_ROOT / "best.pt"
SMOKE_MODEL_PATH = PROJECT_ROOT / "outputs" / "smoke" / "best.pt"
SAMPLE_SCENE_PATH = PROJECT_ROOT / "examples" / "sample_scene.json"


class TrainingManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._status: dict[str, Any] = {
            "state": "idle",
            "message": "就绪",
            "epoch": 0,
            "total_epochs": 0,
            "history": [],
            "run_id": None,
            "global_best_updated": False,
        }

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            status = copy.deepcopy(self._status)
        status["model"] = model_info()
        return status

    def start(self, options: dict[str, Any]) -> dict[str, Any]:
        config = _build_web_config(options)
        run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        run_dir = WEB_OUTPUT_ROOT / "runs" / run_id
        config.training.output_dir = str(run_dir)

        with self._lock:
            if self._status["state"] == "running":
                raise RuntimeError("A training run is already active")
            self._status = {
                "state": "running",
                "message": "正在准备数据集",
                "epoch": 0,
                "total_epochs": config.training.epochs,
                "history": [],
                "run_id": run_id,
                "global_best_updated": False,
            }

        thread = threading.Thread(
            target=self._run,
            args=(config, run_id, run_dir),
            daemon=True,
            name=f"trajectory-training-{run_id}",
        )
        thread.start()
        return self.snapshot()

    def _run(
        self, config: ExperimentConfig, run_id: str, run_dir: Path
    ) -> None:
        try:
            summary = train_experiment(config, self._on_epoch)
            updated = _register_best_model(run_id, run_dir, summary)
            with self._lock:
                self._status.update(
                    {
                        "state": "completed",
                        "message": (
                            "已保存新的全局最佳模型"
                            if updated
                            else "训练完成，保留已有全局最佳模型"
                        ),
                        "best_minADE": summary["best_minADE"],
                        "elapsed_seconds": summary["elapsed_seconds"],
                        "global_best_updated": updated,
                    }
                )
        except Exception as exc:  # pragma: no cover - exercised by integration use
            traceback.print_exc()
            with self._lock:
                self._status.update(
                    {
                        "state": "error",
                        "message": str(exc),
                        "error": type(exc).__name__,
                    }
                )

    def _on_epoch(self, record: dict[str, float]) -> None:
        with self._lock:
            self._status["epoch"] = int(record["epoch"])
            self._status["message"] = f"第 {int(record['epoch'])} 轮完成"
            self._status["history"].append(record)


def _int_option(
    options: dict[str, Any], name: str, default: int, minimum: int, maximum: int
) -> int:
    value = int(options.get(name, default))
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


def _build_web_config(options: dict[str, Any]) -> ExperimentConfig:
    config = ExperimentConfig.from_yaml(PROJECT_ROOT / "configs" / "default.yaml")
    config.training.epochs = _int_option(options, "epochs", 3, 1, 100)
    config.data.train_scenes = _int_option(
        options, "train_scenes", 300, 16, 100_000
    )
    config.data.val_scenes = _int_option(options, "val_scenes", 100, 8, 20_000)
    config.training.batch_size = _int_option(options, "batch_size", 32, 1, 512)
    device = str(options.get("device", "auto"))
    if device not in {"auto", "cpu", "cuda"}:
        raise ValueError("device must be auto, cpu, or cuda")
    config.training.device = device
    return config


def _read_registry() -> dict[str, Any] | None:
    if not REGISTRY_PATH.exists():
        return None
    with REGISTRY_PATH.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def _display_path(path: Path) -> str:
    try:
        return str(path.relative_to(PROJECT_ROOT))
    except ValueError:
        return str(path)


def _register_best_model(
    run_id: str, run_dir: Path, summary: dict[str, Any]
) -> bool:
    WEB_OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    registry = _read_registry()
    score = float(summary["best_minADE"])
    should_update = (
        registry is None
        or not GLOBAL_BEST_PATH.exists()
        or score < float(registry["best_minADE"])
    )
    if not should_update:
        return False

    shutil.copy2(run_dir / "best.pt", GLOBAL_BEST_PATH)
    best_record = min(summary["history"], key=lambda row: row["val_minADE"])
    write_json(
        REGISTRY_PATH,
        {
            "best_minADE": score,
            "best_minFDE": float(best_record["val_minFDE"]),
            "epoch": int(best_record["epoch"]),
            "run_id": run_id,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "checkpoint": _display_path(GLOBAL_BEST_PATH),
        },
    )
    return True


def _active_checkpoint() -> tuple[Path | None, str]:
    if GLOBAL_BEST_PATH.exists():
        return GLOBAL_BEST_PATH, "web-best"
    if SMOKE_MODEL_PATH.exists():
        return SMOKE_MODEL_PATH, "smoke-fallback"
    return None, "unavailable"


def model_info() -> dict[str, Any]:
    checkpoint, source = _active_checkpoint()
    info: dict[str, Any] = {
        "available": checkpoint is not None,
        "source": source,
        "checkpoint": (
            _display_path(checkpoint) if checkpoint else None
        ),
    }
    if source == "web-best":
        info.update(_read_registry() or {})
    return info


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    manager = TrainingManager()
    app.config["training_manager"] = manager

    @app.get("/")
    def index():
        return send_from_directory(WEB_ROOT, "index.html")

    @app.get("/assets/<path:filename>")
    def assets(filename: str):
        return send_from_directory(WEB_ROOT, filename)

    @app.get("/vendor/<path:filename>")
    def vendor(filename: str):
        return send_from_directory(PROJECT_ROOT / "node_modules" / "three", filename)

    @app.get("/api/health")
    def health():
        return jsonify({"status": "ok"})

    @app.get("/api/sample")
    def sample():
        with SAMPLE_SCENE_PATH.open("r", encoding="utf-8") as handle:
            return jsonify(json.load(handle))

    @app.get("/api/status")
    def status():
        return jsonify(manager.snapshot())

    @app.post("/api/train")
    def train():
        try:
            payload = request.get_json(silent=True) or {}
            return jsonify(manager.start(payload)), 202
        except (ValueError, RuntimeError) as exc:
            status_code = 409 if isinstance(exc, RuntimeError) else 400
            return jsonify({"error": str(exc)}), status_code

    @app.post("/api/predict")
    def predict():
        checkpoint_path, source = _active_checkpoint()
        if checkpoint_path is None:
                return jsonify({"error": "没有可用的已训练模型"}), 503
        try:
            payload = request.get_json(force=True)
            device = resolve_device("auto")
            model, config, checkpoint = load_checkpoint(checkpoint_path, device)
            result, _ = predict_scene(model, config.data, payload, device)
            result["model"] = {
                "source": source,
                "checkpoint": _display_path(checkpoint_path),
                "epoch": int(checkpoint["epoch"]),
                "metrics": checkpoint.get("metrics", {}),
            }
            return jsonify(result)
        except (ValueError, TypeError, json.JSONDecodeError) as exc:
            return jsonify({"error": str(exc)}), 400

    return app


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the trajectory web application")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--debug", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    create_app().run(
        host=args.host,
        port=args.port,
        debug=args.debug,
        threaded=True,
        use_reloader=False,
    )


if __name__ == "__main__":
    main()
