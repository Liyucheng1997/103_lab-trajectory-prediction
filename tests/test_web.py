import json

from intersection_prediction import web


def test_web_config_validates_limits():
    config = web._build_web_config(
        {
            "epochs": 2,
            "train_scenes": 32,
            "val_scenes": 16,
            "batch_size": 4,
            "device": "cpu",
        }
    )

    assert config.training.epochs == 2
    assert config.data.train_scenes == 32
    assert config.training.device == "cpu"


def test_register_best_model_keeps_lower_score(tmp_path, monkeypatch):
    output_root = tmp_path / "web"
    registry_path = output_root / "model_registry.json"
    global_best = output_root / "best.pt"
    monkeypatch.setattr(web, "WEB_OUTPUT_ROOT", output_root)
    monkeypatch.setattr(web, "REGISTRY_PATH", registry_path)
    monkeypatch.setattr(web, "GLOBAL_BEST_PATH", global_best)

    first_run = output_root / "runs" / "first"
    first_run.mkdir(parents=True)
    (first_run / "best.pt").write_bytes(b"first")
    first_summary = {
        "best_minADE": 2.0,
        "history": [{"epoch": 1.0, "val_minADE": 2.0, "val_minFDE": 4.0}],
    }
    assert web._register_best_model("first", first_run, first_summary)

    second_run = output_root / "runs" / "second"
    second_run.mkdir(parents=True)
    (second_run / "best.pt").write_bytes(b"second")
    second_summary = {
        "best_minADE": 3.0,
        "history": [{"epoch": 1.0, "val_minADE": 3.0, "val_minFDE": 5.0}],
    }
    assert not web._register_best_model("second", second_run, second_summary)
    assert global_best.read_bytes() == b"first"
    assert json.loads(registry_path.read_text(encoding="utf-8"))["run_id"] == "first"


def test_web_health_and_sample_endpoints():
    client = web.create_app().test_client()

    assert client.get("/api/health").get_json() == {"status": "ok"}
    sample = client.get("/api/sample").get_json()
    assert len(sample["agents"]) == 3
    assert client.get("/").status_code == 200
