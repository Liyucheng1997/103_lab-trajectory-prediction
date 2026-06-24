# 路口行人与车辆多模态轨迹预测

这是一个面向自动驾驶局部功能验证的小型 PyTorch 项目。模型根据路口内多个车辆与行人的历史二维轨迹，同时预测每个主体未来的多条候选轨迹及其概率。

## 已实现能力

- 车辆直行、左转、右转，以及行人直接过街、等待后过街的合成场景。
- 可变主体数量的批处理与 padding mask。
- GRU 历史轨迹编码器。
- Transformer 主体交互编码器。
- 每个主体 `K` 条候选轨迹及模式概率。
- best-of-K 回归、模式分类、终点多样性联合损失。
- minADE、minFDE、Top-1 ADE/FDE、miss rate，以及车辆/行人分项指标。
- 训练、独立评估、JSON 轨迹推理和 PNG 可视化。
- Three.js 三维路口、轨迹动画和浏览器训练/预测控制台。

默认设置使用 8 帧历史和 12 帧未来，采样间隔为 0.5 秒，即观察 4 秒并预测未来 6 秒。

## 安装

```powershell
python -m pip install -e .
```

当前机器的 Anaconda 环境若出现 `libiomp5md.dll already initialized`，应优先新建干净环境。仅用于临时验证时可在当前 PowerShell 会话设置：

```powershell
$env:KMP_DUPLICATE_LIB_OK="TRUE"
```

## 快速训练

CPU 快速验证：

```powershell
python -m intersection_prediction.train `
  --epochs 2 `
  --train-scenes 300 `
  --val-scenes 100 `
  --output-dir outputs/quick
```

完整默认训练：

```powershell
python -m intersection_prediction.train --config configs/default.yaml
```

最佳模型保存在 `outputs/default/best.pt`，最后一轮模型保存在 `outputs/default/last.pt`。

## 三维 Web 控制台

安装 Python 包和本地 Three.js 依赖：

```powershell
python -m pip install -e .
npm install
```

启动服务：

```powershell
$env:KMP_DUPLICATE_LIB_OK="TRUE"
python -m intersection_prediction.web --port 8000
```

浏览器打开 `http://127.0.0.1:8000`。页面提供：

- 可调整训练轮数、数据规模、批大小和计算设备。
- 后台训练与逐轮 minADE、minFDE、损失进度。
- 每次训练独立保存在 `outputs/web/runs/<run_id>/`。
- 仅当新模型的验证集 minADE 更低时更新 `outputs/web/best.pt`。
- 预测始终使用全局最佳模型；本地存在 smoke 模型时可在首次网页训练前回退使用。
- Three.js 3D 路口、车辆/行人、历史轨迹、六模式预测及最高概率轨迹动画。

首次克隆若没有本地检查点，请先在网页点击训练。GitHub `v1.0.0` Release 同时提供了演示用 `best.pt`，可放入 `outputs/web/best.pt` 后直接预测。

## 评估

```powershell
python -m intersection_prediction.evaluate `
  --checkpoint outputs/default/best.pt `
  --scenes 800
```

## 对外部轨迹进行预测

```powershell
python -m intersection_prediction.predict `
  --checkpoint outputs/default/best.pt `
  --input examples/sample_scene.json `
  --output outputs/sample_prediction.json `
  --plot outputs/sample_prediction.png
```

输入 JSON：

```json
{
  "history_dt": 0.5,
  "agents": [
    {
      "id": "vehicle-1",
      "type": "vehicle",
      "history": [[-10.0, -1.8], [-7.5, -1.8]]
    },
    {
      "id": "pedestrian-1",
      "type": "pedestrian",
      "history": [[-2.0, 7.0], [-1.3, 7.0]]
    }
  ]
}
```

坐标单位为米，轨迹顺序从旧到新。输入可以多于或少于 8 帧，程序会按 `history_dt` 重采样到模型所需的时间轴。支持 `car/truck/bus/person` 类型别名。

## 模型结构

```text
历史位置 + 速度 + 主体类型
           |
       GRU 编码
           |
  Transformer 社会交互
           |
   +-------+--------+
   |                |
模式概率头       K 模式残差解码器
                    |
             恒速基线 + 残差
                    |
              K 条未来轨迹
```

恒速轨迹作为解码基线，网络学习转弯、停车和主体交互造成的残差。这样可保证初始输出连续，并提高小数据训练的稳定性。

## 运行测试

```powershell
python -m pytest -q
```

## 接入真实数据

`collate_scenes` 所需的单场景字段为：

- `history`: `[agents, obs_len, 2]`
- `future`: `[agents, pred_len, 2]`
- `agent_types`: `[agents]`，车辆为 `0`，行人为 `1`
- `agent_ids`: 主体 ID 序列
- `maneuver_labels`: 可选的调试标签

将真实跟踪结果转换成这一结构即可复用模型、训练器和指标。生产用途还应增加高精地图、交通灯状态、车道拓扑、不确定性校准和真实数据集验证。本项目不是可直接部署的自动驾驶安全组件。
