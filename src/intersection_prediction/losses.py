from __future__ import annotations

import torch
import torch.nn.functional as F


def multimodal_trajectory_loss(
    predictions: dict[str, torch.Tensor],
    target: torch.Tensor,
    agent_mask: torch.Tensor,
    classification_weight: float = 0.5,
    diversity_weight: float = 0.05,
    diversity_margin: float = 2.0,
) -> tuple[torch.Tensor, dict[str, float]]:
    trajectories = predictions["trajectories"]
    logits = predictions["mode_logits"]
    num_modes = trajectories.shape[2]

    displacement_errors = torch.linalg.vector_norm(
        trajectories - target.unsqueeze(2), dim=-1
    )
    average_errors = displacement_errors.mean(dim=-1)
    best_mode = average_errors.argmin(dim=-1)
    gather_index = best_mode[:, :, None, None, None].expand(
        -1, -1, 1, target.shape[2], 2
    )
    best_trajectory = trajectories.gather(2, gather_index).squeeze(2)

    regression_per_agent = F.smooth_l1_loss(
        best_trajectory, target, reduction="none"
    ).mean(dim=(-1, -2))
    valid_count = agent_mask.sum().clamp_min(1)
    regression_loss = (regression_per_agent * agent_mask).sum() / valid_count

    if agent_mask.any():
        classification_loss = F.cross_entropy(
            logits[agent_mask], best_mode[agent_mask]
        )
    else:
        classification_loss = trajectories.sum() * 0.0

    if num_modes > 1:
        final_points = trajectories[:, :, :, -1]
        pairwise_distances = torch.cdist(final_points, final_points)
        off_diagonal = ~torch.eye(
            num_modes, dtype=torch.bool, device=trajectories.device
        )
        diversity_penalty = F.relu(
            diversity_margin - pairwise_distances[..., off_diagonal]
        ).mean(dim=-1)
        diversity_loss = (diversity_penalty * agent_mask).sum() / valid_count
    else:
        diversity_loss = trajectories.sum() * 0.0

    total_loss = (
        regression_loss
        + classification_weight * classification_loss
        + diversity_weight * diversity_loss
    )
    components = {
        "loss": float(total_loss.detach()),
        "regression_loss": float(regression_loss.detach()),
        "classification_loss": float(classification_loss.detach()),
        "diversity_loss": float(diversity_loss.detach()),
    }
    return total_loss, components

