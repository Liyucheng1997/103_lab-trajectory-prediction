from __future__ import annotations

from pathlib import Path
from typing import Sequence

import matplotlib.pyplot as plt
import numpy as np

from .data import PEDESTRIAN, VEHICLE


def plot_scene(
    history: np.ndarray,
    agent_types: np.ndarray,
    output_path: str | Path,
    predictions: np.ndarray | None = None,
    probabilities: np.ndarray | None = None,
    future: np.ndarray | None = None,
    agent_ids: Sequence[str] | None = None,
    max_modes: int = 6,
) -> None:
    fig, ax = plt.subplots(figsize=(9, 9))
    _draw_intersection(ax)
    colors = {VEHICLE: "#1769aa", PEDESTRIAN: "#d1495b"}
    labels_used: set[str] = set()

    for agent_index in range(history.shape[0]):
        agent_type = int(agent_types[agent_index])
        color = colors[agent_type]
        type_label = "Vehicle" if agent_type == VEHICLE else "Pedestrian"
        history_label = f"{type_label} history"
        if history_label in labels_used:
            history_label = None
        else:
            labels_used.add(history_label)

        ax.plot(
            history[agent_index, :, 0],
            history[agent_index, :, 1],
            color=color,
            linewidth=2.5,
            marker="o",
            markersize=3,
            label=history_label,
            zorder=5,
        )
        ax.scatter(
            history[agent_index, -1, 0],
            history[agent_index, -1, 1],
            color=color,
            edgecolor="white",
            linewidth=0.8,
            s=55,
            zorder=7,
        )
        if agent_ids:
            ax.annotate(
                agent_ids[agent_index],
                history[agent_index, -1],
                xytext=(5, 5),
                textcoords="offset points",
                fontsize=8,
                color="#202124",
                zorder=8,
            )

        if future is not None:
            ground_truth = np.vstack([history[agent_index, -1], future[agent_index]])
            label = "Ground truth" if "Ground truth" not in labels_used else None
            labels_used.add("Ground truth")
            ax.plot(
                ground_truth[:, 0],
                ground_truth[:, 1],
                color="#111111",
                linestyle="--",
                linewidth=1.8,
                label=label,
                zorder=4,
            )

        if predictions is not None:
            mode_order = np.arange(predictions.shape[1])
            if probabilities is not None:
                mode_order = np.argsort(probabilities[agent_index])[::-1]
            for rank, mode_index in enumerate(mode_order[:max_modes]):
                probability = (
                    float(probabilities[agent_index, mode_index])
                    if probabilities is not None
                    else 1.0 / predictions.shape[1]
                )
                predicted = np.vstack(
                    [
                        history[agent_index, -1],
                        predictions[agent_index, mode_index],
                    ]
                )
                label = (
                    "Predicted modes"
                    if "Predicted modes" not in labels_used and rank == 0
                    else None
                )
                if label:
                    labels_used.add(label)
                ax.plot(
                    predicted[:, 0],
                    predicted[:, 1],
                    color=color,
                    linewidth=1.0 + 2.5 * probability,
                    alpha=0.18 + 0.72 * probability,
                    label=label,
                    zorder=3,
                )

    all_points = [history.reshape(-1, 2)]
    if future is not None:
        all_points.append(future.reshape(-1, 2))
    if predictions is not None:
        all_points.append(predictions.reshape(-1, 2))
    points = np.concatenate(all_points, axis=0)
    extent = max(22.0, float(np.abs(points).max()) + 4.0)
    ax.set_xlim(-extent, extent)
    ax.set_ylim(-extent, extent)
    ax.set_aspect("equal")
    ax.set_xlabel("x (m)")
    ax.set_ylabel("y (m)")
    ax.set_title("Multimodal Intersection Trajectory Prediction")
    ax.legend(loc="upper right", framealpha=0.92)
    ax.grid(False)
    fig.tight_layout()

    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path, dpi=160)
    plt.close(fig)


def _draw_intersection(ax: plt.Axes) -> None:
    ax.set_facecolor("#f4f5f6")
    road_color = "#555b60"
    lane_color = "#d9d9d9"
    ax.axhspan(-6, 6, color=road_color, zorder=0)
    ax.axvspan(-6, 6, color=road_color, zorder=0)
    ax.axhline(0, color=lane_color, linestyle=(0, (8, 8)), linewidth=1, zorder=1)
    ax.axvline(0, color=lane_color, linestyle=(0, (8, 8)), linewidth=1, zorder=1)

    stripe_positions = np.linspace(-4.8, 4.8, 9)
    for position in stripe_positions:
        ax.add_patch(
            plt.Rectangle(
                (position - 0.32, 6.7),
                0.64,
                2.2,
                color="#f1f1f1",
                alpha=0.85,
                zorder=1,
            )
        )
        ax.add_patch(
            plt.Rectangle(
                (position - 0.32, -8.9),
                0.64,
                2.2,
                color="#f1f1f1",
                alpha=0.85,
                zorder=1,
            )
        )
        ax.add_patch(
            plt.Rectangle(
                (6.7, position - 0.32),
                2.2,
                0.64,
                color="#f1f1f1",
                alpha=0.85,
                zorder=1,
            )
        )
        ax.add_patch(
            plt.Rectangle(
                (-8.9, position - 0.32),
                2.2,
                0.64,
                color="#f1f1f1",
                alpha=0.85,
                zorder=1,
            )
        )

