# Changelog

## 1.1.0 - 2026-10-02

- Rebuilt the 3D scene as modules under `web/scene/` with fully procedural assets.
- Added a detailed intersection: curbs with corner radii, paved sidewalks, lane markings, guide arrows, left-turn guide lines, mast-arm traffic and pedestrian signals with a timed two-phase cycle, street lights, trees, bus stop, signage, city blocks, park, parking lot and skyline.
- Added four vehicle body types with glazing, lights, plates, mirrors and steerable spinning wheels; brake lights and turn signals follow the predicted motion.
- Added articulated pedestrians with distance-driven gait animation.
- Added shader-based trajectory ribbons, endpoint markers and time ticks; selectable prediction modes per agent.
- Added sky-based IBL, soft shadows, ACES tone mapping, bloom, day/night switching, timeline playback, BEV/follow cameras, picking and occluding-building fade.
- Fixed the mirrored world mapping (`Z = -y`) so left turns render as left turns.
- Stopped status polling once the static demo mode is detected.

## 1.0.0 - 2026-06-24

- Added interaction-aware multimodal trajectory prediction for vehicles and pedestrians.
- Added synthetic intersection data generation, training, evaluation, and JSON inference.
- Added best-of-K loss and minADE/minFDE metrics by agent type.
- Added best-checkpoint retention across browser-triggered training runs.
- Added a responsive Three.js intersection with animated multimodal trajectories.
- Added Flask APIs and a web console for training and prediction.
