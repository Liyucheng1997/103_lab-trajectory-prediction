from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml


@dataclass
class DataConfig:
    obs_len: int = 8
    pred_len: int = 12
    dt: float = 0.5
    position_scale: float = 20.0
    min_agents: int = 3
    max_agents: int = 10
    train_scenes: int = 4000
    val_scenes: int = 800
    seed: int = 42


@dataclass
class ModelConfig:
    hidden_dim: int = 128
    type_embedding_dim: int = 8
    num_attention_heads: int = 4
    num_transformer_layers: int = 2
    dropout: float = 0.1
    num_modes: int = 6


@dataclass
class TrainingConfig:
    batch_size: int = 32
    epochs: int = 20
    learning_rate: float = 1e-3
    weight_decay: float = 1e-4
    classification_weight: float = 0.5
    diversity_weight: float = 0.05
    diversity_margin: float = 2.0
    gradient_clip: float = 5.0
    num_workers: int = 0
    device: str = "auto"
    output_dir: str = "outputs/default"


@dataclass
class ExperimentConfig:
    data: DataConfig = field(default_factory=DataConfig)
    model: ModelConfig = field(default_factory=ModelConfig)
    training: TrainingConfig = field(default_factory=TrainingConfig)

    @classmethod
    def from_yaml(cls, path: str | Path) -> "ExperimentConfig":
        with Path(path).open("r", encoding="utf-8") as handle:
            raw = yaml.safe_load(handle) or {}
        return cls.from_dict(raw)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "ExperimentConfig":
        return cls(
            data=DataConfig(**raw.get("data", {})),
            model=ModelConfig(**raw.get("model", {})),
            training=TrainingConfig(**raw.get("training", {})),
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

