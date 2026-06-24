from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from .config import DataConfig

VEHICLE = 0
PEDESTRIAN = 1
AGENT_TYPE_NAMES = {VEHICLE: "vehicle", PEDESTRIAN: "pedestrian"}
AGENT_TYPE_IDS = {name: idx for idx, name in AGENT_TYPE_NAMES.items()}


@dataclass(frozen=True)
class Scene:
    history: np.ndarray
    future: np.ndarray
    agent_types: np.ndarray
    agent_ids: tuple[str, ...]
    maneuver_labels: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "history": self.history,
            "future": self.future,
            "agent_types": self.agent_types,
            "agent_ids": self.agent_ids,
            "maneuver_labels": self.maneuver_labels,
        }


class SyntheticIntersectionDataset(Dataset[dict[str, Any]]):
    """Deterministic mixed-agent scenes with ambiguous intersection maneuvers."""

    def __init__(self, size: int, config: DataConfig, seed_offset: int = 0) -> None:
        self.size = size
        self.config = config
        self.seed_offset = seed_offset

    def __len__(self) -> int:
        return self.size

    def __getitem__(self, index: int) -> dict[str, Any]:
        rng = np.random.default_rng(self.config.seed + self.seed_offset + index)
        scene = generate_intersection_scene(rng, self.config)
        return scene.to_dict()


def generate_intersection_scene(
    rng: np.random.Generator,
    config: DataConfig,
) -> Scene:
    num_agents = int(rng.integers(config.min_agents, config.max_agents + 1))
    total_steps = config.obs_len + config.pred_len

    histories: list[np.ndarray] = []
    futures: list[np.ndarray] = []
    types: list[int] = []
    ids: list[str] = []
    maneuvers: list[str] = []

    for agent_index in range(num_agents):
        agent_type = VEHICLE if rng.random() < 0.65 else PEDESTRIAN
        if agent_type == VEHICLE:
            trajectory, maneuver = _generate_vehicle_trajectory(
                rng, total_steps, config.obs_len, config.dt
            )
            prefix = "veh"
        else:
            trajectory, maneuver = _generate_pedestrian_trajectory(
                rng, total_steps, config.obs_len, config.dt
            )
            prefix = "ped"

        histories.append(trajectory[: config.obs_len])
        futures.append(trajectory[config.obs_len :])
        types.append(agent_type)
        ids.append(f"{prefix}-{agent_index + 1}")
        maneuvers.append(maneuver)

    return Scene(
        history=np.stack(histories).astype(np.float32),
        future=np.stack(futures).astype(np.float32),
        agent_types=np.asarray(types, dtype=np.int64),
        agent_ids=tuple(ids),
        maneuver_labels=tuple(maneuvers),
    )


def _generate_vehicle_trajectory(
    rng: np.random.Generator,
    total_steps: int,
    obs_len: int,
    dt: float,
) -> tuple[np.ndarray, str]:
    approach_heading = float(rng.choice([0.0, math.pi / 2, math.pi, -math.pi / 2]))
    maneuver = str(rng.choice(["straight", "left", "right"], p=[0.5, 0.25, 0.25]))
    turn_delta = {"straight": 0.0, "left": math.pi / 2, "right": -math.pi / 2}[
        maneuver
    ]
    speed = float(rng.uniform(4.5, 9.0))
    crossing_step = float(obs_len + rng.uniform(-1.0, 3.0))
    initial_direction = np.array(
        [math.cos(approach_heading), math.sin(approach_heading)], dtype=np.float64
    )
    lateral_direction = np.array(
        [-initial_direction[1], initial_direction[0]], dtype=np.float64
    )
    position = (
        -initial_direction * speed * dt * crossing_step
        + lateral_direction * rng.uniform(-1.2, 1.2)
    )

    trajectory = np.zeros((total_steps, 2), dtype=np.float64)
    trajectory[0] = position
    acceleration = float(rng.uniform(-0.08, 0.12))

    for step in range(1, total_steps):
        speed_at_step = max(2.0, speed + acceleration * step)
        if maneuver == "straight":
            turn_progress = 0.0
        else:
            turn_progress = 1.0 / (
                1.0 + math.exp(-(step - crossing_step - 1.5) / 1.25)
            )
        heading = approach_heading + turn_delta * turn_progress
        velocity = speed_at_step * np.array(
            [math.cos(heading), math.sin(heading)], dtype=np.float64
        )
        trajectory[step] = trajectory[step - 1] + velocity * dt

    trajectory += rng.normal(0.0, 0.05, size=trajectory.shape)
    return trajectory, maneuver


def _generate_pedestrian_trajectory(
    rng: np.random.Generator,
    total_steps: int,
    obs_len: int,
    dt: float,
) -> tuple[np.ndarray, str]:
    axis_heading = float(rng.choice([0.0, math.pi / 2, math.pi, -math.pi / 2]))
    maneuver = str(rng.choice(["cross", "wait_then_cross"], p=[0.68, 0.32]))
    speed = float(rng.uniform(0.9, 1.8))
    crossing_step = float(obs_len + rng.uniform(-2.0, 2.0))
    direction = np.array(
        [math.cos(axis_heading), math.sin(axis_heading)], dtype=np.float64
    )
    perpendicular = np.array([-direction[1], direction[0]], dtype=np.float64)
    crosswalk_offset = float(rng.choice([-6.0, 6.0]) + rng.uniform(-0.5, 0.5))
    position = (
        -direction * speed * dt * crossing_step
        + perpendicular * crosswalk_offset
    )
    wait_steps = int(rng.integers(3, 8)) if maneuver == "wait_then_cross" else 0

    trajectory = np.zeros((total_steps, 2), dtype=np.float64)
    trajectory[0] = position
    for step in range(1, total_steps):
        future_step = step - obs_len
        is_waiting = maneuver == "wait_then_cross" and 0 <= future_step < wait_steps
        current_speed = 0.05 if is_waiting else speed
        trajectory[step] = trajectory[step - 1] + direction * current_speed * dt

    trajectory += rng.normal(0.0, 0.025, size=trajectory.shape)
    return trajectory, maneuver


def collate_scenes(samples: list[dict[str, Any]]) -> dict[str, Any]:
    batch_size = len(samples)
    max_agents = max(sample["history"].shape[0] for sample in samples)
    obs_len = samples[0]["history"].shape[1]
    pred_len = samples[0]["future"].shape[1]

    history = torch.zeros(batch_size, max_agents, obs_len, 2, dtype=torch.float32)
    future = torch.zeros(batch_size, max_agents, pred_len, 2, dtype=torch.float32)
    agent_types = torch.zeros(batch_size, max_agents, dtype=torch.long)
    agent_mask = torch.zeros(batch_size, max_agents, dtype=torch.bool)
    agent_ids: list[tuple[str, ...]] = []
    maneuver_labels: list[tuple[str, ...]] = []

    for batch_index, sample in enumerate(samples):
        count = sample["history"].shape[0]
        history[batch_index, :count] = torch.from_numpy(sample["history"])
        future[batch_index, :count] = torch.from_numpy(sample["future"])
        agent_types[batch_index, :count] = torch.from_numpy(sample["agent_types"])
        agent_mask[batch_index, :count] = True
        agent_ids.append(tuple(sample["agent_ids"]))
        maneuver_labels.append(tuple(sample["maneuver_labels"]))

    return {
        "history": history,
        "future": future,
        "agent_types": agent_types,
        "agent_mask": agent_mask,
        "agent_ids": agent_ids,
        "maneuver_labels": maneuver_labels,
    }


def make_dataloaders(
    config: DataConfig,
    batch_size: int,
    num_workers: int = 0,
) -> tuple[DataLoader[dict[str, Any]], DataLoader[dict[str, Any]]]:
    train_dataset = SyntheticIntersectionDataset(config.train_scenes, config)
    val_dataset = SyntheticIntersectionDataset(
        config.val_scenes, config, seed_offset=1_000_000
    )
    generator = torch.Generator().manual_seed(config.seed)
    train_loader = DataLoader(
        train_dataset,
        batch_size=batch_size,
        shuffle=True,
        num_workers=num_workers,
        collate_fn=collate_scenes,
        generator=generator,
    )
    val_loader = DataLoader(
        val_dataset,
        batch_size=batch_size,
        shuffle=False,
        num_workers=num_workers,
        collate_fn=collate_scenes,
    )
    return train_loader, val_loader

