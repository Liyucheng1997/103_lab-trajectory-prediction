from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .config import DataConfig
from .data import AGENT_TYPE_IDS
from .runtime import load_checkpoint, resolve_device, write_json
from .visualization import plot_scene

TYPE_ALIASES = {
    "vehicle": "vehicle",
    "car": "vehicle",
    "truck": "vehicle",
    "bus": "vehicle",
    "pedestrian": "pedestrian",
    "person": "pedestrian",
}


def predict_scene(
    model: torch.nn.Module,
    data_config: DataConfig,
    payload: dict[str, Any],
    device: torch.device,
) -> tuple[dict[str, Any], dict[str, np.ndarray]]:
    history, agent_types, agent_ids = prepare_scene(payload, data_config)
    history_tensor = torch.from_numpy(history).unsqueeze(0).to(device)
    type_tensor = torch.from_numpy(agent_types).unsqueeze(0).to(device)
    mask = torch.ones(1, history.shape[0], dtype=torch.bool, device=device)

    with torch.no_grad():
        predictions = model(history_tensor, type_tensor, mask)
        trajectories = predictions["trajectories"][0].cpu().numpy()
        probabilities = torch.softmax(predictions["mode_logits"][0], dim=-1)
        probabilities_np = probabilities.cpu().numpy()

    agents_output: list[dict[str, Any]] = []
    for agent_index, agent_id in enumerate(agent_ids):
        sorted_modes = np.argsort(probabilities_np[agent_index])[::-1]
        modes = [
            {
                "rank": int(rank),
                "mode_index": int(mode_index),
                "probability": float(probabilities_np[agent_index, mode_index]),
                "trajectory": trajectories[agent_index, mode_index].tolist(),
            }
            for rank, mode_index in enumerate(sorted_modes)
        ]
        agents_output.append(
            {
                "id": agent_id,
                "type": payload["agents"][agent_index]["type"],
                "modes": modes,
            }
        )

    result = {
        "prediction_dt": data_config.dt,
        "observation_steps": data_config.obs_len,
        "prediction_steps": data_config.pred_len,
        "agents": agents_output,
    }
    arrays = {
        "history": history,
        "agent_types": agent_types,
        "agent_ids": np.asarray(agent_ids, dtype=object),
        "trajectories": trajectories,
        "probabilities": probabilities_np,
    }
    return result, arrays


def prepare_scene(
    payload: dict[str, Any], data_config: DataConfig
) -> tuple[np.ndarray, np.ndarray, list[str]]:
    if not payload.get("agents"):
        raise ValueError("Input JSON must contain a non-empty 'agents' list")
    source_dt = float(payload.get("history_dt", data_config.dt))
    if source_dt <= 0:
        raise ValueError("history_dt must be positive")

    histories: list[np.ndarray] = []
    agent_types: list[int] = []
    agent_ids: list[str] = []
    for index, agent in enumerate(payload["agents"]):
        raw_type = str(agent.get("type", "")).lower()
        canonical_type = TYPE_ALIASES.get(raw_type)
        if canonical_type is None:
            raise ValueError(f"Unsupported agent type: {raw_type!r}")
        raw_history = np.asarray(agent.get("history"), dtype=np.float32)
        if raw_history.ndim != 2 or raw_history.shape[1] != 2:
            raise ValueError(
                f"Agent {index} history must have shape [time, 2]"
            )
        if raw_history.shape[0] < 2 or not np.isfinite(raw_history).all():
            raise ValueError(
                f"Agent {index} history needs at least 2 finite positions"
            )
        histories.append(
            _resample_history(raw_history, source_dt, data_config.dt, data_config.obs_len)
        )
        agent_types.append(AGENT_TYPE_IDS[canonical_type])
        agent_ids.append(str(agent.get("id", f"agent-{index + 1}")))

    return (
        np.stack(histories).astype(np.float32),
        np.asarray(agent_types, dtype=np.int64),
        agent_ids,
    )


def _resample_history(
    history: np.ndarray,
    source_dt: float,
    target_dt: float,
    target_steps: int,
) -> np.ndarray:
    source_times = np.arange(-(history.shape[0] - 1), 1, dtype=np.float32) * source_dt
    target_times = np.arange(-(target_steps - 1), 1, dtype=np.float32) * target_dt
    return np.stack(
        [
            np.interp(target_times, source_times, history[:, coordinate])
            for coordinate in range(2)
        ],
        axis=-1,
    ).astype(np.float32)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Predict trajectories from JSON tracks")
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", default="outputs/prediction.json")
    parser.add_argument("--plot")
    parser.add_argument("--device", default="auto")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    device = resolve_device(args.device)
    model, config, checkpoint = load_checkpoint(args.checkpoint, device)
    del checkpoint
    with Path(args.input).open("r", encoding="utf-8") as handle:
        payload = json.load(handle)
    result, arrays = predict_scene(model, config.data, payload, device)
    write_json(args.output, result)
    if args.plot:
        plot_scene(
            history=arrays["history"],
            agent_types=arrays["agent_types"],
            output_path=args.plot,
            predictions=arrays["trajectories"],
            probabilities=arrays["probabilities"],
            agent_ids=arrays["agent_ids"].tolist(),
        )
    print(f"Prediction written to {args.output}")
    if args.plot:
        print(f"Visualization written to {args.plot}")


if __name__ == "__main__":
    main()
