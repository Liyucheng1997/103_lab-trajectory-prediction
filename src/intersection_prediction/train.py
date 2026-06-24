from __future__ import annotations

import argparse
import json
import time
from collections import defaultdict
from pathlib import Path
from typing import Callable

import torch

from .config import ExperimentConfig
from .data import make_dataloaders
from .losses import multimodal_trajectory_loss
from .metrics import trajectory_metrics
from .model import MultimodalTrajectoryPredictor
from .runtime import (
    move_batch_to_device,
    resolve_device,
    save_checkpoint,
    seed_everything,
    write_json,
)


def train_experiment(
    config: ExperimentConfig,
    progress_callback: Callable[[dict[str, float]], None] | None = None,
) -> dict[str, object]:
    seed_everything(config.data.seed)
    device = resolve_device(config.training.device)
    output_dir = Path(config.training.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    write_json(output_dir / "resolved_config.json", config.to_dict())

    train_loader, val_loader = make_dataloaders(
        config.data,
        config.training.batch_size,
        config.training.num_workers,
    )
    model = MultimodalTrajectoryPredictor(config.data, config.model).to(device)
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=config.training.learning_rate,
        weight_decay=config.training.weight_decay,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
        optimizer, T_max=max(config.training.epochs, 1)
    )

    history: list[dict[str, float]] = []
    best_min_ade = float("inf")
    started = time.perf_counter()

    for epoch in range(1, config.training.epochs + 1):
        train_stats = _run_training_epoch(model, train_loader, optimizer, config, device)
        val_stats = evaluate_model(model, val_loader, config, device)
        scheduler.step()

        record = {
            "epoch": float(epoch),
            "learning_rate": float(optimizer.param_groups[0]["lr"]),
            **{f"train_{key}": value for key, value in train_stats.items()},
            **{f"val_{key}": value for key, value in val_stats.items()},
        }
        history.append(record)
        print(json.dumps(record, ensure_ascii=False))

        save_checkpoint(
            output_dir / "last.pt", model, config, epoch, val_stats, optimizer
        )
        if val_stats["minADE"] < best_min_ade:
            best_min_ade = val_stats["minADE"]
            save_checkpoint(
                output_dir / "best.pt", model, config, epoch, val_stats, optimizer
            )
        if progress_callback is not None:
            progress_callback(record.copy())

    elapsed = time.perf_counter() - started
    summary = {
        "best_minADE": best_min_ade,
        "epochs": config.training.epochs,
        "elapsed_seconds": elapsed,
        "device": str(device),
        "history": history,
    }
    write_json(output_dir / "training_history.json", summary)
    return summary


def _run_training_epoch(
    model: MultimodalTrajectoryPredictor,
    loader: torch.utils.data.DataLoader,
    optimizer: torch.optim.Optimizer,
    config: ExperimentConfig,
    device: torch.device,
) -> dict[str, float]:
    model.train()
    totals: defaultdict[str, float] = defaultdict(float)
    total_agents = 0

    for batch in loader:
        batch = move_batch_to_device(batch, device)
        optimizer.zero_grad(set_to_none=True)
        predictions = model(
            batch["history"], batch["agent_types"], batch["agent_mask"]
        )
        loss, components = multimodal_trajectory_loss(
            predictions,
            batch["future"],
            batch["agent_mask"],
            classification_weight=config.training.classification_weight,
            diversity_weight=config.training.diversity_weight,
            diversity_margin=config.training.diversity_margin,
        )
        loss.backward()
        torch.nn.utils.clip_grad_norm_(
            model.parameters(), config.training.gradient_clip
        )
        optimizer.step()

        agent_count = int(batch["agent_mask"].sum())
        total_agents += agent_count
        for key, value in components.items():
            totals[key] += value * agent_count

    return {key: value / max(total_agents, 1) for key, value in totals.items()}


@torch.no_grad()
def evaluate_model(
    model: MultimodalTrajectoryPredictor,
    loader: torch.utils.data.DataLoader,
    config: ExperimentConfig,
    device: torch.device,
) -> dict[str, float]:
    model.eval()
    totals: defaultdict[str, float] = defaultdict(float)
    weights: defaultdict[str, int] = defaultdict(int)

    for batch in loader:
        batch = move_batch_to_device(batch, device)
        predictions = model(
            batch["history"], batch["agent_types"], batch["agent_mask"]
        )
        loss, loss_parts = multimodal_trajectory_loss(
            predictions,
            batch["future"],
            batch["agent_mask"],
            classification_weight=config.training.classification_weight,
            diversity_weight=config.training.diversity_weight,
            diversity_margin=config.training.diversity_margin,
        )
        del loss
        metrics = trajectory_metrics(
            predictions,
            batch["future"],
            batch["agent_mask"],
            batch["agent_types"],
        )
        combined = {**loss_parts, **metrics}
        all_count = int(batch["agent_mask"].sum())
        vehicle_count = int(
            (batch["agent_mask"] & (batch["agent_types"] == 0)).sum()
        )
        pedestrian_count = int(
            (batch["agent_mask"] & (batch["agent_types"] == 1)).sum()
        )
        for key, value in combined.items():
            if key.startswith("vehicle_"):
                weight = vehicle_count
            elif key.startswith("pedestrian_"):
                weight = pedestrian_count
            else:
                weight = all_count
            totals[key] += value * weight
            weights[key] += weight

    return {
        key: totals[key] / max(weights[key], 1)
        for key in sorted(totals)
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train the trajectory predictor")
    parser.add_argument("--config", default="configs/default.yaml")
    parser.add_argument("--epochs", type=int)
    parser.add_argument("--train-scenes", type=int)
    parser.add_argument("--val-scenes", type=int)
    parser.add_argument("--batch-size", type=int)
    parser.add_argument("--device")
    parser.add_argument("--output-dir")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    config = ExperimentConfig.from_yaml(args.config)
    if args.epochs is not None:
        config.training.epochs = args.epochs
    if args.train_scenes is not None:
        config.data.train_scenes = args.train_scenes
    if args.val_scenes is not None:
        config.data.val_scenes = args.val_scenes
    if args.batch_size is not None:
        config.training.batch_size = args.batch_size
    if args.device is not None:
        config.training.device = args.device
    if args.output_dir is not None:
        config.training.output_dir = args.output_dir

    summary = train_experiment(config)
    print(
        f"Training complete: best minADE={summary['best_minADE']:.3f} m, "
        f"checkpoint={Path(config.training.output_dir) / 'best.pt'}"
    )


if __name__ == "__main__":
    main()
