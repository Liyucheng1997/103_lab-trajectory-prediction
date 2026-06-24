import numpy as np

from intersection_prediction.config import DataConfig
from intersection_prediction.data import SyntheticIntersectionDataset, collate_scenes


def test_synthetic_dataset_and_collation() -> None:
    config = DataConfig(min_agents=2, max_agents=5)
    dataset = SyntheticIntersectionDataset(3, config)
    samples = [dataset[index] for index in range(3)]
    batch = collate_scenes(samples)

    assert batch["history"].shape[0] == 3
    assert batch["history"].shape[2:] == (config.obs_len, 2)
    assert batch["future"].shape[2:] == (config.pred_len, 2)
    assert batch["agent_mask"].sum() >= 6
    assert np.isfinite(samples[0]["history"]).all()
    assert set(samples[0]["agent_types"].tolist()).issubset({0, 1})


def test_dataset_is_deterministic_by_index() -> None:
    config = DataConfig(seed=7)
    dataset = SyntheticIntersectionDataset(2, config)
    first = dataset[1]
    second = dataset[1]
    np.testing.assert_allclose(first["history"], second["history"])
    np.testing.assert_allclose(first["future"], second["future"])

