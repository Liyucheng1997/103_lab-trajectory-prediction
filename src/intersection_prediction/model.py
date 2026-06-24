from __future__ import annotations

import torch
from torch import nn

from .config import DataConfig, ModelConfig


class MultimodalTrajectoryPredictor(nn.Module):
    """GRU track encoder + Transformer social encoder + K-mode decoder."""

    def __init__(self, data_config: DataConfig, model_config: ModelConfig) -> None:
        super().__init__()
        if model_config.hidden_dim % model_config.num_attention_heads != 0:
            raise ValueError("hidden_dim must be divisible by num_attention_heads")

        self.obs_len = data_config.obs_len
        self.pred_len = data_config.pred_len
        self.position_scale = data_config.position_scale
        self.num_modes = model_config.num_modes
        hidden_dim = model_config.hidden_dim

        self.type_embedding = nn.Embedding(2, model_config.type_embedding_dim)
        temporal_input_dim = 4 + model_config.type_embedding_dim
        self.temporal_encoder = nn.GRU(
            input_size=temporal_input_dim,
            hidden_size=hidden_dim,
            batch_first=True,
        )
        self.position_projection = nn.Sequential(
            nn.Linear(2, hidden_dim),
            nn.ReLU(),
            nn.Linear(hidden_dim, hidden_dim),
        )

        social_layer = nn.TransformerEncoderLayer(
            d_model=hidden_dim,
            nhead=model_config.num_attention_heads,
            dim_feedforward=hidden_dim * 4,
            dropout=model_config.dropout,
            activation="gelu",
            batch_first=True,
            norm_first=True,
        )
        self.social_encoder = nn.TransformerEncoder(
            social_layer,
            num_layers=model_config.num_transformer_layers,
            enable_nested_tensor=False,
        )
        self.social_norm = nn.LayerNorm(hidden_dim)

        self.mode_embeddings = nn.Embedding(self.num_modes, hidden_dim)
        self.decoder = nn.Sequential(
            nn.Linear(hidden_dim * 2, hidden_dim * 2),
            nn.GELU(),
            nn.Dropout(model_config.dropout),
            nn.Linear(hidden_dim * 2, hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, self.pred_len * 2),
        )
        self.mode_classifier = nn.Sequential(
            nn.Linear(hidden_dim, hidden_dim),
            nn.GELU(),
            nn.Dropout(model_config.dropout),
            nn.Linear(hidden_dim, self.num_modes),
        )

        final_layer = self.decoder[-1]
        nn.init.zeros_(final_layer.weight)
        nn.init.zeros_(final_layer.bias)

    def forward(
        self,
        history: torch.Tensor,
        agent_types: torch.Tensor,
        agent_mask: torch.Tensor,
    ) -> dict[str, torch.Tensor]:
        if history.ndim != 4 or history.shape[-1] != 2:
            raise ValueError("history must have shape [batch, agents, time, 2]")
        if history.shape[2] != self.obs_len:
            raise ValueError(
                f"Expected {self.obs_len} observed steps, got {history.shape[2]}"
            )

        batch_size, num_agents, obs_len, _ = history.shape
        normalized_positions = history / self.position_scale
        normalized_velocities = torch.zeros_like(normalized_positions)
        normalized_velocities[:, :, 1:] = (
            history[:, :, 1:] - history[:, :, :-1]
        ) / self.position_scale

        type_features = self.type_embedding(agent_types).unsqueeze(2)
        type_features = type_features.expand(-1, -1, obs_len, -1)
        temporal_features = torch.cat(
            [normalized_positions, normalized_velocities, type_features], dim=-1
        )
        flat_features = temporal_features.reshape(
            batch_size * num_agents, obs_len, -1
        )
        _, hidden = self.temporal_encoder(flat_features)
        agent_features = hidden[-1].reshape(batch_size, num_agents, -1)
        agent_features = agent_features + self.position_projection(
            normalized_positions[:, :, -1]
        )

        social_features = self.social_encoder(
            agent_features, src_key_padding_mask=~agent_mask
        )
        social_features = self.social_norm(social_features + agent_features)
        social_features = social_features * agent_mask.unsqueeze(-1)

        mode_features = self.mode_embeddings.weight.view(
            1, 1, self.num_modes, -1
        ).expand(batch_size, num_agents, -1, -1)
        context = social_features.unsqueeze(2).expand(-1, -1, self.num_modes, -1)
        decoder_input = torch.cat([context, mode_features], dim=-1)
        residual_steps = self.decoder(decoder_input).view(
            batch_size, num_agents, self.num_modes, self.pred_len, 2
        )

        last_velocity = history[:, :, -1] - history[:, :, -2]
        base_steps = (last_velocity / self.position_scale).view(
            batch_size, num_agents, 1, 1, 2
        )
        normalized_steps = base_steps + residual_steps
        relative_trajectories = (
            torch.cumsum(normalized_steps, dim=3) * self.position_scale
        )
        trajectories = history[:, :, -1].view(
            batch_size, num_agents, 1, 1, 2
        ) + relative_trajectories
        trajectories = trajectories * agent_mask[:, :, None, None, None]

        mode_logits = self.mode_classifier(social_features)
        mode_logits = mode_logits.masked_fill(~agent_mask.unsqueeze(-1), -1e9)
        return {"trajectories": trajectories, "mode_logits": mode_logits}
