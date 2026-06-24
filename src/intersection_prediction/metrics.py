from __future__ import annotations

import torch

from .data import AGENT_TYPE_NAMES


@torch.no_grad()
def trajectory_metrics(
    predictions: dict[str, torch.Tensor],
    target: torch.Tensor,
    agent_mask: torch.Tensor,
    agent_types: torch.Tensor | None = None,
    miss_threshold: float = 2.0,
) -> dict[str, float]:
    trajectories = predictions["trajectories"]
    logits = predictions["mode_logits"]
    distances = torch.linalg.vector_norm(
        trajectories - target.unsqueeze(2), dim=-1
    )
    ade_per_mode = distances.mean(dim=-1)
    fde_per_mode = distances[..., -1]
    min_ade = ade_per_mode.min(dim=-1).values
    min_fde = fde_per_mode.min(dim=-1).values
    top_mode = logits.argmax(dim=-1)
    top_ade = ade_per_mode.gather(-1, top_mode.unsqueeze(-1)).squeeze(-1)
    top_fde = fde_per_mode.gather(-1, top_mode.unsqueeze(-1)).squeeze(-1)

    metrics = _masked_metrics(
        min_ade, min_fde, top_ade, top_fde, agent_mask, miss_threshold
    )
    if agent_types is not None:
        for type_id, type_name in AGENT_TYPE_NAMES.items():
            type_mask = agent_mask & (agent_types == type_id)
            if type_mask.any():
                type_metrics = _masked_metrics(
                    min_ade,
                    min_fde,
                    top_ade,
                    top_fde,
                    type_mask,
                    miss_threshold,
                )
                metrics.update(
                    {f"{type_name}_{key}": value for key, value in type_metrics.items()}
                )
    return metrics


def _masked_metrics(
    min_ade: torch.Tensor,
    min_fde: torch.Tensor,
    top_ade: torch.Tensor,
    top_fde: torch.Tensor,
    mask: torch.Tensor,
    miss_threshold: float,
) -> dict[str, float]:
    count = mask.sum().clamp_min(1)

    def mean(value: torch.Tensor) -> float:
        return float((value * mask).sum() / count)

    return {
        "minADE": mean(min_ade),
        "minFDE": mean(min_fde),
        "top1_ADE": mean(top_ade),
        "top1_FDE": mean(top_fde),
        "miss_rate": mean((min_fde > miss_threshold).float()),
    }

