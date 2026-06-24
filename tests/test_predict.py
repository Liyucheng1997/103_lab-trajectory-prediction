import numpy as np
import pytest

from intersection_prediction.config import DataConfig
from intersection_prediction.predict import prepare_scene


def test_prepare_scene_resamples_and_accepts_aliases() -> None:
    payload = {
        "history_dt": 1.0,
        "agents": [
            {
                "id": "car-1",
                "type": "car",
                "history": [[-4.0, 0.0], [-2.0, 0.0], [0.0, 0.0]],
            },
            {
                "id": "person-1",
                "type": "person",
                "history": [[0.0, -1.0], [0.0, 0.0]],
            },
        ],
    }
    config = DataConfig(obs_len=5, dt=0.5)
    history, agent_types, ids = prepare_scene(payload, config)

    assert history.shape == (2, 5, 2)
    assert agent_types.tolist() == [0, 1]
    assert ids == ["car-1", "person-1"]
    np.testing.assert_allclose(history[0, -1], [0.0, 0.0])


def test_prepare_scene_rejects_unknown_type() -> None:
    payload = {
        "agents": [
            {"type": "bicycle", "history": [[0.0, 0.0], [1.0, 0.0]]}
        ]
    }
    with pytest.raises(ValueError, match="Unsupported agent type"):
        prepare_scene(payload, DataConfig())

