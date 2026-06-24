from __future__ import annotations

import argparse
import json

from torch.utils.data import DataLoader

from .data import SyntheticIntersectionDataset, collate_scenes
from .runtime import load_checkpoint, resolve_device
from .train import evaluate_model


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Evaluate a saved checkpoint")
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--scenes", type=int, default=800)
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--device", default="auto")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    device = resolve_device(args.device)
    model, config, checkpoint = load_checkpoint(args.checkpoint, device)
    dataset = SyntheticIntersectionDataset(
        args.scenes, config.data, seed_offset=2_000_000
    )
    loader = DataLoader(
        dataset,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=config.training.num_workers,
        collate_fn=collate_scenes,
    )
    metrics = evaluate_model(model, loader, config, device)
    payload = {
        "checkpoint_epoch": checkpoint.get("epoch"),
        "scenes": args.scenes,
        "metrics": metrics,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

