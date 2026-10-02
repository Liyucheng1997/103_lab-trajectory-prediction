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
- Three.js 工程级三维场景：程序化城市路口、车辆与行人模型、多模态轨迹回放和浏览器训练/预测控制台。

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
- Three.js 3D 路口、车辆/行人、历史轨迹、六模式预测及时间轴回放（详见下文“三维场景”）。

首次克隆若没有本地检查点，请先在网页点击训练。GitHub `v1.0.0` Release 同时提供了演示用 `best.pt`，可放入 `outputs/web/best.pt` 后直接预测。

## 三维场景

`web/scene/` 下的模块全部为程序化建模，不依赖外部模型或贴图文件，本地 Flask 与 GitHub Pages 均可直接运行。

| 模块 | 内容 |
| --- | --- |
| `environment.js` | 双向四车道十字路口（车道 3.5 m、右侧通行）：圆角路缘石、铺装人行道、斑马线、停止线、导向箭头、左转导引线、轮迹磨损与修补块；悬臂式信号灯与行人灯（两相位定时循环）、路灯、行道树、公交站、限速牌、路名牌、护栏桩；四个街区的建筑（玻璃幕墙/砖墙/混凝土立面、底商、雨篷、屋顶设备）、口袋公园、停车场与远景天际线 |
| `vehicles.js` | 轿车、SUV、两厢车、MPV 四种车型：侧视轮廓挤出 + 车顶内倾与车头收窄，独立侧窗/挡风玻璃、车灯、车牌、后视镜、门缝、轮毂与刹车卡钳；车轮按行驶距离滚动，前轮按横摆角速度转向，自动点亮刹车灯与转向灯 |
| `pedestrians.js` | 关节化人体（躯干、头发、四肢、鞋），步态相位由行进距离驱动，静止时平滑过渡到站立 |
| `trajectories.js` | 贴地着色器飘带：宽度/透明度随模式概率变化，Top-1 带流动箭头，终点圆环 + 方向箭头，每秒一个时间刻度 |
| `agents.js` | 观测历史 + 选定预测模式拼接成连续运动学轨迹，计算速度、加速度、航向与横摆角速度；感知框与悬浮标签 |
| `viewer.js` | PBR 材质 + 天空 IBL、软阴影、ACES 色调映射与 Bloom；昼夜切换、时间轴回放、透视/鸟瞰/跟随相机、点击拾取、遮挡建筑自动淡化 |

坐标约定：数据坐标 `x` 向东、`y` 向北；世界坐标 `X = x`、`Z = -y`，保持右手系，左转在画面上也是左转。

交互方式：

- 点击车辆/行人或右下图例选中主体，左侧信息卡显示速度、航向与各预测模式的概率和意图，点击模式即可切换回放轨迹。
- 底部时间轴可播放、暂停、拖动和逐帧步进，灰色段为观测历史，青色段为预测时域。
- 快捷键：`空格` 播放/暂停，`←/→` 逐帧，`1/2/3` 透视/鸟瞰/跟随，`N` 昼夜，`R` 重置视角，`Esc` 取消选择。
- URL 加 `?debug` 时可在浏览器控制台通过 `window.viewer` 调试场景。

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
