import torch

from intersection_prediction.config import DataConfig, ModelConfig
from intersection_prediction.data import SyntheticIntersectionDataset, collate_scenes
from intersection_prediction.losses import multimodal_trajectory_loss
from intersection_prediction.model import MultimodalTrajectoryPredictor


def test_model_shapes_and_backward() -> None:
    data_config = DataConfig(min_agents=2, max_agents=4)
    model_config = ModelConfig(
        hidden_dim=32,
        type_embedding_dim=4,
        num_attention_heads=4,
        num_transformer_layers=1,
        num_modes=3,
    )
    dataset = SyntheticIntersectionDataset(2, data_config)
    batch = collate_scenes([dataset[0], dataset[1]])
    model = MultimodalTrajectoryPredictor(data_config, model_config)

    output = model(
        batch["history"], batch["agent_types"], batch["agent_mask"]
    )
    assert output["trajectories"].shape == (
        2,
        batch["history"].shape[1],
        model_config.num_modes,
        data_config.pred_len,
        2,
    )
    assert output["mode_logits"].shape[-1] == model_config.num_modes

    loss, parts = multimodal_trajectory_loss(
        output, batch["future"], batch["agent_mask"]
    )
    loss.backward()
    assert torch.isfinite(loss)
    assert parts["loss"] > 0


def test_padded_agent_outputs_are_masked() -> None:
    data_config = DataConfig(min_agents=2, max_agents=5)
    model_config = ModelConfig(
        hidden_dim=32,
        num_attention_heads=4,
        num_transformer_layers=1,
        num_modes=2,
    )
    dataset = SyntheticIntersectionDataset(2, data_config)
    batch = collate_scenes([dataset[0], dataset[1]])
    model = MultimodalTrajectoryPredictor(data_config, model_config)
    output = model(
        batch["history"], batch["agent_types"], batch["agent_mask"]
    )

    padded = ~batch["agent_mask"]
    if padded.any():
        assert torch.count_nonzero(output["trajectories"][padded]) == 0

