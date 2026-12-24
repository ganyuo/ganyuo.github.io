---
title: 'PyTorch深度学习-序列模型'
published: 2026-12-22 11:34:20
category: 学习笔记
tags: [学习笔记,深度学习,序列模型,PyTorch]
series: "PyTorch深度学习"
description: 从序列预测问题出发，介绍马尔科夫假设，并用 PyTorch 实现 MLP 下一个样本预测，对比单步预测与多步预测的误差累积现象。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 运行环境：PyTorch 2.x，代码会自动选择可用的 CUDA/ROCm 设备，没有 GPU 时回退到 CPU。实验数据是一维带噪正弦序列，固定随机种子为 0，下文数值和配图都来自同一套代码的一次运行。

序列模型处理按时间或位置排列的数据，文本、语音、气温和传感器读数都属于这一类。相邻观测通常不独立，前面的取值会影响后面的结果。本文先从序列预测问题出发，介绍马尔科夫假设，再用一个 MLP 完成“用前 4 个点预测下 1 个点”的基线实验，最后对比单步预测与多步预测的结果。

| 章节 | 内容 |
| --- | --- |
| 一、序列预测与 MLP 基线 | 序列建模目标、马尔科夫假设与 MLP 基线 |
| 二、用 MLP 预测下一个样本 | 数据构造、模型训练、单步与多步预测代码 |
| 三、运行结果与分析 | 单步效果、多步误差累积及其原因 |

# 一、序列预测与 MLP 基线

## 1.1 序列模型在预测什么

许多数据天然带有顺序。文本是词或字符的序列，语音是采样点的序列，气温、股价和传感器读数则构成时间序列。对长度为 $T$ 的序列 $x_1,x_2,\dots,x_T$，序列模型通常关心条件分布

$$
p(x_1,x_2,\dots,x_T)=\prod_{t=1}^{T}p(x_t\mid x_1,\dots,x_{t-1})
$$

这个分解表示：第 $t$ 个值取决于它之前的所有观测。实际做回归预测时，模型一般不需要输出完整分布，只要给出下一个值的点估计 $\hat{x}_{t+1}$，再用预测值与真实值之间的误差训练即可。本文使用的损失是均方误差：

$$
\mathcal{L}=\frac{1}{N}\sum_{i=1}^{N}(\hat{y}_i-y_i)^2
$$

预测方式需要区分两种设置。模型接收真实历史 $x_1,\dots,x_t$ 并输出 $\hat{x}_{t+1}$，这是**单步预测**；如果还要继续预测 $x_{t+2}$，却拿不到真实的 $x_{t+1}$，就只能把 $\hat{x}_{t+1}$ 填回输入，再预测下一项，如此反复，这是**多步预测**。两者的误差表现差别很大，后文的实验会直接展示这一点。

## 1.2 马尔科夫假设

1.1 节的条件分布 $p(x_t\mid x_1,\dots,x_{t-1})$ 把全部历史都作为条件。真实序列的历史可能很长，直接对完整历史建模会让输入维度随序列长度增长，也让模型更难找到规律。马尔科夫假设（Markov assumption）对此做了一个简化：预测下一个值时，只需要看最近的有限个观测，更早的历史不再提供额外信息。

只依赖前一个观测时，称为一阶马尔科夫假设：

$$
p(x_t\mid x_1,\dots,x_{t-1})\approx p(x_t\mid x_{t-1})
$$

更一般地，依赖前 $\tau$ 个观测时，称为 $\tau$ 阶马尔科夫假设：

$$
p(x_t\mid x_1,\dots,x_{t-1})\approx p(x_t\mid x_{t-\tau},\dots,x_{t-1})
$$

这里的阶数 $\tau$ 表示建模时保留多少个最近观测。$\tau=1$ 时只看前一项，$\tau=4$ 时只看前 4 项。更准确地说，给定最近 $\tau$ 个观测后，更早的历史不再改变下一个值的条件分布；过去的信息仍然可能有用，只是被假定已经包含在这个固定长度的窗口里。

这个假设把“依赖全部历史”换成了“依赖固定长度窗口”。输入形状因此固定，滑动窗口可以顺利构造监督学习样本，MLP 也能直接处理这样的特征向量。代价是窗口之外的信息会被丢弃：如果序列存在较长周期的趋势或远距离依赖，窗口太短就看不到这些规律。阶数 $\tau$ 越大，保留的历史越多，输入维度也越高，需要在信息损失和模型复杂度之间取舍。后面的 MLP 基线直接采用 $\tau=4$ 的马尔科夫窗口。

## 1.3 用 MLP 建立基线

下面用多层感知机（MLP）实现一个基线：按照 1.2 节的马尔科夫假设，固定只看最近 $\tau$ 个观测，把这 $\tau$ 个数拼成一个普通特征向量，交给模型预测下一个值。取 $\tau=4$ 时，输入和输出可以写成

$$
\mathbf{z}_t=[x_t,x_{t+1},x_{t+2},x_{t+3}]
$$

$$
\mathbf{h}_t=\mathrm{ReLU}\left(\mathbf{W}_1\mathbf{z}_t+\mathbf{b}_1\right),
\qquad
\hat{x}_{t+4}=\mathbf{W}_2\mathbf{h}_t+b_2
$$

MLP 只把窗口当作普通特征向量，并未额外建模时间结构，滑动窗口只是把序列切成了监督学习样本。这样做的优点是结构简单，可以直接复用普通回归模型的训练流程；局限是输入长度固定，模型每次只能看到最近 $\tau$ 个观测。先把这条基线跑通，可以看清数据构造、训练流程以及滚动预测中的误差问题。

---

# 二、用 MLP 预测下一个样本

实验使用一维带噪正弦序列，取窗口长度 $\tau=4$，用连续 4 个观测预测下一个观测。以下代码按顺序执行，可以完成数据生成、模型训练、单步预测、多步预测和绘图。

## 2.1 生成带噪正弦序列

序列由正弦信号叠加高斯噪声构成：

$$
x_t=\sin(0.01t)+\varepsilon_t,\qquad
\varepsilon_t\sim\mathcal{N}(0,0.2^2),\qquad
t=1,2,\dots,1000
$$

正弦项的周期为 $2\pi/0.01\approx 628$ 个时间步，1000 个点大约覆盖 1.6 个周期。噪声标准差为 0.2，模型需要从带噪观测中恢复平滑的周期趋势。

```python
import matplotlib.pyplot as plt
import torch
from torch import nn
from torch.utils import data

# 固定随机种子，便于复现实验
torch.manual_seed(0)

# 生成带噪正弦序列：1000 个时间步
t_num = 1000
time = torch.arange(1, t_num + 1, dtype=torch.float32)
x = torch.sin(0.01 * time) + torch.normal(0, 0.2, (t_num,))
```

`x` 的形状是 `[1000]`，后续所有特征窗口和标签都从这条序列切出来。

## 2.2 用滑动窗口构造特征和标签

取窗口长度 `tau = 4`。对每个起始位置 $i$，特征由 $x_i$ 到 $x_{i+3}$ 组成，标签是下一项 $x_{i+4}$。展开成矩阵就是

$$
\mathbf{X}=
\begin{bmatrix}
x_1 & x_2 & x_3 & x_4 \\
x_2 & x_3 & x_4 & x_5 \\
\vdots & \vdots & \vdots & \vdots \\
x_{996} & x_{997} & x_{998} & x_{999}
\end{bmatrix},
\qquad
\mathbf{y}=
\begin{bmatrix}
x_5 \\
x_6 \\
\vdots \\
x_{1000}
\end{bmatrix}
$$

特征矩阵大小为 $996\times4$，标签向量大小为 $996\times1$。前 600 个窗口用于训练，对应标签 $x_5$ 到 $x_{604}$；剩余 396 个窗口用于测试，对应标签 $x_{605}$ 到 $x_{1000}$。训练集和测试集按时间先后切分，`DataLoader` 的 `shuffle=True` 只打乱训练批次的顺序，不会把测试窗口混进训练。

```python
# 用前 4 个时间步预测下一个时间步
tau = 4
features = torch.zeros((t_num - tau, tau))
for i in range(tau):
    features[:, i] = x[i:t_num - tau + i]
labels = x[tau:].reshape(-1, 1)

# 前 600 个窗口用于训练，其余用于测试
batch_size = 16
train_num = 600
train_set = data.TensorDataset(features[:train_num], labels[:train_num])
train_iter = data.DataLoader(train_set, batch_size=batch_size, shuffle=True)

print(features.shape, labels.shape)
```

输出：

```text
torch.Size([996, 4]) torch.Size([996, 1])
```

## 2.3 搭建 MLP 并训练

网络采用单隐藏层结构：输入维度 4，隐藏层 10 个单元并使用 ReLU 激活，输出维度 1。线性层权重用 Xavier 均匀初始化，损失函数为均方误差，优化器为 Adam，学习率 0.01，批大小 16，训练 10 个 epoch。

```python
# 输入维度 4，隐藏层 10 个单元，输出 1 个预测值
net = nn.Sequential(
    nn.Linear(tau, 10),
    nn.ReLU(),
    nn.Linear(10, 1),
)

# 对线性层权重做 Xavier 初始化
for layer in net.modules():
    if isinstance(layer, nn.Linear):
        nn.init.xavier_uniform_(layer.weight)

loss_fn = nn.MSELoss()
optimizer = torch.optim.Adam(net.parameters(), lr=0.01)
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
net.to(device)
print("training on", device)

num_epochs = 10
for epoch in range(num_epochs):
    net.train()
    total_loss = 0.0
    total_count = 0
    for X, y in train_iter:
        X = X.to(device)
        y = y.to(device)
        optimizer.zero_grad()
        y_hat = net(X)
        loss = loss_fn(y_hat, y)
        loss.backward()
        optimizer.step()
        # 按批内样本数加权累计，得到整个 epoch 的平均损失
        total_loss += loss.item() * y.shape[0]
        total_count += y.shape[0]
    print(f"epoch {epoch + 1}, loss {total_loss / total_count:.4f}")
```

输出：

```text
training on cuda
epoch 1, loss 0.7032
epoch 2, loss 0.0643
epoch 3, loss 0.0608
epoch 4, loss 0.0599
epoch 5, loss 0.0582
epoch 6, loss 0.0568
epoch 7, loss 0.0569
epoch 8, loss 0.0557
epoch 9, loss 0.0550
epoch 10, loss 0.0554
```

`cuda` 表示本次运行选择了 GPU，没有 GPU 的机器上这里会显示 `cpu`。训练损失在第 1 个 epoch 后从 0.7032 降到 0.0643，最终降到 0.0554。生成数据时噪声方差为 0.04，训练损失已经接近这一水平，说明 MLP 基本学会了从 4 个带噪观测中恢复正弦趋势。

## 2.4 单步预测与多步预测

训练结束后把模型移回 CPU 并切换到评估模式。单步预测直接把 `features` 中的真实窗口送入网络，得到 996 个预测值，依次对应 $x_5$ 到 $x_{1000}$。

多步预测从下标 600 开始滚动。先准备长度为 1000 的结果向量，把前 600 个位置填成真实观测，之后每一步把最近的 4 个值作为输入，把输出写回结果向量：

$$
\hat{x}_i=f_\theta\left(\hat{x}_{i-4},\hat{x}_{i-3},\hat{x}_{i-2},\hat{x}_{i-1}\right),
\qquad i=600,601,\dots,999
$$

最早几步的窗口还包含真实历史值，随着下标增大，窗口会完全由模型生成的预测值组成。

```python
net.to("cpu")
net.eval()

with torch.no_grad():
    # 单步预测：每个窗口都使用真实观测值
    onestep_preds = net(features).reshape(-1)

    # 多步预测：下标 600 之后不再读取真实未来值，而是把预测值填回窗口
    multistep_preds = torch.zeros(t_num)
    multistep_preds[:train_num] = x[:train_num]
    for i in range(train_num, t_num):
        window = multistep_preds[i - tau:i].reshape(1, -1)
        multistep_preds[i] = net(window)
```

## 2.5 评估与绘图

计算误差时要注意单步预测和多步预测的下标对齐。`onestep_preds[k]` 预测的是 `x[k + tau]`，测试窗口从下标 600 开始，对应真实标签 `x[604:]`，即时间步 605 到 1000。多步预测也取 `[604:]` 这一段，与单步预测在完全相同的 396 个时间步上计算 MSE。

```python
# 单步测试集：从 features[600] 开始，对应时间步 605 到 1000
single_test_mse = torch.mean(
    (onestep_preds[train_num:] - x[train_num + tau:]) ** 2
).item()

# 多步测试集：取相同时间步 605 到 1000，便于与单步预测对比
multi_test_mse = torch.mean(
    (multistep_preds[train_num + tau:] - x[train_num + tau:]) ** 2
).item()

print(f"single-step test MSE: {single_test_mse:.4f}")
print(f"multi-step test MSE: {multi_test_mse:.4f}")
```

输出：

```text
single-step test MSE: 0.0583
multi-step test MSE: 1.3538
```

最后把原始序列、单步预测和多步预测画成三行子图，并在多步子图上标出滚动预测的起点。两条预测曲线看起来差别很大，下一章会结合图形和数值具体分析。

```python
# 对比原始序列、单步预测和多步预测
fig, axes = plt.subplots(3, 1, figsize=(8, 9), sharex=True)
curves = [
    (time.numpy(), x.numpy(), "Original data"),
    (time[tau:].numpy(), onestep_preds.numpy(), "One-step predictions"),
    (time.numpy(), multistep_preds.numpy(), "Multi-step predictions"),
]
for ax, (xs, ys, title) in zip(axes, curves):
    ax.plot(xs, ys, label=title)
    ax.set_title(title)
    ax.set_ylabel("x")
    ax.legend(loc="best")
    ax.grid(True, alpha=0.3)

# 标出多步预测的起点：下标 600 之后不再读取真实未来值
axes[2].axvline(train_num, color="red", linestyle="--", linewidth=1)
axes[2].axvspan(train_num, t_num, color="gray", alpha=0.1)
axes[2].set_xlabel("time")
plt.tight_layout()
plt.show()
```

---

# 三、运行结果与分析

下图把原始数据、单步预测和多步预测放在一起对比。多步子图中的红色虚线位于下标 600 处，虚线右侧的灰色区域里，模型不再读取真实未来值。

![原始序列、单步预测与多步预测对比](./images/sequence-mlp-prediction.avif)

## 3.1 单步预测基本正常

图中间一行是单步预测。曲线在训练段和测试段都贴着正弦信号的起伏，峰值和谷值的位置基本一致，整体比原始观测平滑。模型学到的是周期趋势，没有逐点拟合噪声。

测试集上的单步 MSE 为 0.0583，均方根误差约为 0.24，与生成数据时 0.2 的噪声标准差处于同一量级。每个时间步的输入都是真实观测窗口，预测误差不会进入下一步的输入，因此单步预测相当于在真实历史上反复做一步回归。它能说明模型学会了“给定最近 4 个真实值，预测下一个值”，但不能说明模型具备长期预测能力。

## 3.2 多步预测会累积误差

多步预测从时间步 601 开始。最初几步还能大致延续序列走势，随后很快偏离。图底部曲线在 600 之后不久就变平，稳定在约 -0.60，而真实正弦信号（见上方原始数据）继续上升到 1.14 左右再回落，两者彻底脱节。

下面列出从多步预测起点算起，若干步之后的预测值与绝对误差：

| 预测步数 | 真实值 | 预测值 | 绝对误差 |
| --- | --- | --- | --- |
| 1 | -0.2401 | -0.3925 | 0.1523 |
| 10 | -0.3815 | -0.5303 | 0.1489 |
| 20 | -0.1228 | -0.5817 | 0.4589 |
| 50 | 0.3937 | -0.6014 | 0.9951 |
| 100 | 0.5995 | -0.6018 | 1.2013 |
| 200 | 1.1446 | -0.6018 | 1.7465 |

第 20 步的绝对误差为 0.4589，第 50 步接近 1，第 100 步超过 1.2。误差并不是每一步都严格单调增加，例如前 10 步变化不大，但从整体趋势看，滚动越久，偏离越明显。在相同的 396 个测试时间步上，多步 MSE 为 1.3538，约为单步 MSE 0.0583 的 23 倍。

第 399 步的真实值恰好回落到 -0.51 附近，与平台值接近，单点绝对误差只有 0.0915。这只是周期回落的巧合，曲线并没有重新跟上真实变化，不能用某一个点的偶然接近判断模型恢复了预测能力。

## 3.3 误差为什么会累积

多步预测变差的原因可以分成几层来看。

1. **单步误差是起点**。模型输出与真实值之间总有偏差，噪声、有限样本和网络容量都会让单步预测无法完全准确。单步预测时，这点偏差只影响当前输出，下一步又重新拿到真实观测。
2. **预测值被当成真实输入继续使用**。多步预测中，第 $i$ 步的输入包含前面生成的预测值。前一步的偏差会改变下一步的输出，下一步产生的新误差又进入后续窗口，形成反馈回路。
3. **训练和推理的输入分布不一致**。训练时所有输入窗口都来自真实序列；多步预测时，窗口逐渐由模型自己的输出组成。输入一旦偏离训练分布，模型在推理过程中没有机制自动纠正这种偏离。这类训练与推理不一致的现象常被称为暴露偏差（exposure bias）。
4. **固定窗口缺少长期记忆**。MLP 每一步只看最近 4 个值，无法知道更早之前信号处于什么阶段。本次运行中，当四个输入随滚动逐渐接近时，MLP 对这些近似相同的窗口给出约 -0.60 的输出，反复迭代后形成近似不动点，曲线就变成水平线。

误差累积不是 MLP 独有的问题，任何把自身输出喂回输入的多步滚动预测都可能遇到类似现象。本文的 MLP 基线还受到固定窗口的限制，只能依据最近 4 个观测做判断；窗口之外的信息一旦变得重要，偏离就更难被纠正。因此，评估序列模型时不能只看单步误差，还要观察多步滚动后的表现。

## 3.4 小结

- 用滑动窗口可以把一维序列转成监督学习样本。本文实现了 4→10→1 的 MLP，并用 MSE 和 Adam 训练 10 个 epoch。
- 单步测试 MSE 为 0.0583，预测曲线基本跟上正弦趋势；多步测试 MSE 为 1.3538，约为单步的 23 倍，曲线很快收敛到约 -0.60 的水平线。
- 单步预测始终使用真实历史，误差不会反馈；多步预测把自身输出当作下一步输入，误差反馈、输入分布偏移和固定窗口缺少长期记忆共同导致预测偏离。
- 为改善误差累积问题，循环神经网络（RNN）通过隐藏状态传递更长的历史信息，并在时间步之间共享参数，可以缓解固定窗口带来的信息不足，从而改善多步预测中的误差累积。后续可以把同一份数据、同一数据划分和同一套单步、多步评估方式迁移到 RNN，与 MLP 基线做对比。
