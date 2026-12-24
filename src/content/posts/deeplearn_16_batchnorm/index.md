---
title: 'PyTorch深度学习-批量归一化'
published: 2026-12-10 17:46:52
category: 学习笔记
tags: [学习笔记,深度学习,PyTorch,批量归一化]
series: "PyTorch深度学习"
description: 从零推导并实现批量归一化，对照 PyTorch 的 BatchNorm 层，再把它加到 LeNet 上训练 FashionMNIST，对比不同配置下的收敛表现。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 环境：AMD ROCm 显卡，PyTorch 2.14.0+rocm10.1，torchvision 0.29.0，Python 3.13，batch size 256，数据集为 FashionMNIST。文中所有训练结果均在该环境下实测得到。

批量归一化（Batch Normalization，简称 BN）是 2015 年由 Ioffe 和 Szegedy 提出的一种层，它几乎成了现代卷积网络的标准配置。这篇笔记按“原理 → 从零实现 → PyTorch 内置层 → 在 LeNet 上实战”的顺序整理，最后用 FashionMNIST 做一组对比实验，观察 BN 到底带来了什么变化。

# 一、批量归一化简介

## 1.1 它要解决什么问题

训练深层网络时，每一层的输入分布并不是固定的：前面层的参数一更新，后面层看到的输入分布就跟着变。网络越深，这种漂移被逐层放大，后面的层不得不反复适应新的输入分布，这种现象通常被称为**内部协变量偏移**（internal covariate shift）。

由此带来的实际困难有：

- 学习率不敢调大，稍大一点损失就震荡甚至发散；
- 对参数初始化非常敏感，初始化不好时 Sigmoid、tanh 很容易饱和，梯度接近 0；
- 各层输入尺度不一致，需要精细地调参才能让训练稳定。

批量归一化的思路很直接：既然输入分布会漂移，那就强制把每个通道的激活值重新拉回零均值、单位方差，再通过学习两个参数把这个分布“还原”到网络需要的形状。这样优化地形更平滑，网络可以用更大的学习率、更快地收敛。

## 1.2 计算过程

对一个 mini-batch $\mathcal{B}=\{x_1,x_2,\dots,x_m\}$，BN 先计算批内均值与方差：

$$
\mu_{\mathcal{B}} = \frac{1}{m}\sum_{i=1}^{m} x_i,
\qquad
\sigma_{\mathcal{B}}^2 = \frac{1}{m}\sum_{i=1}^{m}\left(x_i-\mu_{\mathcal{B}}\right)^2
$$

然后标准化，再做仿射变换：

$$
\hat{x}_i = \frac{x_i-\mu_{\mathcal{B}}}{\sqrt{\sigma_{\mathcal{B}}^2+\varepsilon}},
\qquad
y_i = \gamma\,\hat{x}_i + \beta
$$

其中 $\varepsilon$ 是一个很小的常数（通常取 $1\times10^{-5}$），防止方差为 0 时除零；$\gamma$ 和 $\beta$ 是可学习的缩放和平移参数。注意 $\gamma,\beta$ 的存在很关键：如果网络确实需要非零均值或更大的方差，它完全可以学回去，所以 BN 并不会永久破坏表达能力。

下面的流程图概括了训练阶段一次 BN 前向计算的全部动作：

```mermaid
flowchart TD
    A["输入 x，形状 (N, C, H, W)"] --> B["按通道求批内均值与方差"]
    B --> C["标准化 x̂ = (x - μ) / sqrt(σ² + ε)"]
    C --> D["仿射变换 y = γ·x̂ + β"]
    B --> E["更新滑动统计量 running_mean / running_var"]
    E --> F["推理阶段直接使用滑动统计量"]
    D --> G["输出 y"]
```

### 1.2.1 统计量按什么维度求

BN 是“按通道”归一化的：一个通道内的所有样本、所有空间位置共享同一组均值方差。不同输入形状对应的统计维度如下：

| 输入形状 | 典型位置 | 求均值的维度 | 每组统计量对应 |
| --- | --- | --- | --- |
| $(N, C)$ | 全连接层输出 | `dim=0` | 一个通道（特征） |
| $(N, C, H, W)$ | 卷积层输出 | `dim=(0, 2, 3)` | 一个通道（特征图） |

对 4D 输入，均值方差要保留维度（`keepdim=True`），形状为 $(1, C, 1, 1)$，这样才能和输入广播相减；对 2D 输入形状则是 $(1, C)$。

## 1.3 训练与推理的差异

BN 在训练和推理时的行为不一样，这是初学者最容易踩坑的地方：

- **训练阶段**：用当前 batch 的均值方差做标准化，同时把这两个统计量以滑动平均的方式累积下来；
- **推理阶段**：不再看当前 batch，直接用累积的滑动均值、滑动方差做标准化。

原因很实际：推理时可能只来一张图片，单个样本的方差没有意义；而且同一张图片在不同 batch 里必须得到相同的输出，否则预测结果会随 batch 组成而抖动。

滑动统计量的更新公式为：

$$
\text{running\_mean} \leftarrow \rho \cdot \text{running\_mean} + (1-\rho)\cdot \mu_{\mathcal{B}}
$$

$$
\text{running\_var} \leftarrow \rho \cdot \text{running\_var} + (1-\rho)\cdot \sigma_{\mathcal{B}}^2
$$

这里的 $\rho$ 是“保留旧值的比例”。需要特别注意的是，**PyTorch 的 `momentum` 参数含义正好相反**，它表示新统计量的权重：

$$
\text{running\_mean} \leftarrow (1-\text{momentum}) \cdot \text{running\_mean} + \text{momentum}\cdot \mu_{\mathcal{B}}
$$

所以两者等价换算关系是 `自定义 momentum = 1 - torch momentum`，自定义版默认 0.9 恰好对应 PyTorch 默认的 0.1。

下图是前向传播时根据 `net.training` 走不同分支的逻辑：

```mermaid
flowchart TD
    A["前向传播"] --> B{"net.training 为真？"}
    B -->|"是（训练）"| C["用当前 batch 的均值方差标准化"]
    C --> D["按 ρ 更新滑动均值与滑动方差"]
    B -->|"否（推理）"| E["用滑动均值与滑动方差标准化"]
    D --> F["y = γ·x̂ + β"]
    E --> F
    F --> G["输出 y"]
```

正因为如此，训练前要调用 `net.train()`，评估或推理前要调用 `net.eval()`，否则滑动统计量会被测试数据污染，准确率也会异常。

## 1.4 作用与局限

BN 带来的好处：

- 允许使用更大的学习率，收敛更快；
- 降低对初始化的敏感度，Sigmoid/tanh 不容易一开始就饱和；
- 每个 batch 的统计量带有噪声，起到轻微的正则化作用；
- 让损失曲面更平滑，梯度更稳定。

BN 的局限与注意事项：

- 依赖 batch 大小：batch 太小时统计量估计不准，效果明显下降；
- 训练与推理行为不一致，部署时容易出问题；
- 在 RNN、变长序列上使用不方便；
- 它是一种训练技巧，不能替代数据预处理、合理的初始化和优化器选择。

# 二、从零实现批量归一化

## 2.1 核心计算函数

先不依赖任何现成的 BN 层，用张量运算把公式直译出来。函数同时处理 2D 和 4D 输入，并在训练时更新滑动统计量：

```python
import torch

def batch_norm(x, gamma, beta, moving_mean, moving_var,
               is_training, eps=1e-5, momentum=0.9):
    # momentum 在这里表示“旧统计量的保留比例”，与 PyTorch 的 momentum 含义相反
    if not is_training:
        # 推理阶段：使用滑动统计量，不再更新
        x_hat = (x - moving_mean) / torch.sqrt(moving_var + eps)
    else:
        # 训练阶段：使用当前 batch 的统计量
        assert len(x.shape) in (2, 4)
        if len(x.shape) == 2:
            # 全连接层输出 (N, C)：在样本维度上求统计量
            mean = x.mean(dim=0)
            var = ((x - mean) ** 2).mean(dim=0)
        else:
            # 卷积层输出 (N, C, H, W)：在 N、H、W 上求统计量，保留维度以便广播
            mean = x.mean(dim=(0, 2, 3), keepdim=True)
            var = ((x - mean) ** 2).mean(dim=(0, 2, 3), keepdim=True)
        x_hat = (x - mean) / torch.sqrt(var + eps)
        # 滑动平均累积统计量，供推理阶段使用
        moving_mean = momentum * moving_mean + (1.0 - momentum) * mean
        moving_var = momentum * moving_var + (1.0 - momentum) * var
    # 仿射变换，γ 和 β 让网络可以恢复原有的表达能力
    y = gamma * x_hat + beta
    return y, moving_mean.data, moving_var.data
```

几个细节值得留意：

- 训练时用的是**有偏方差**（除以 $m$），和 PyTorch 标准化时的做法一致；
- 返回的是 `moving_mean.data` 和 `moving_var.data`，避免在反向传播图里留下不必要的引用；
- 推理分支完全不碰滑动统计量，保证评估结果稳定。

## 2.2 封装成网络层

把上面的函数包装成一个 `nn.Module`，`γ` 和 `β` 用 `nn.Parameter` 注册为可学习参数，滑动统计量用 `register_buffer` 注册为缓冲区。缓冲区不参与梯度计算，但会随模型一起保存到 `state_dict`、一起搬到 GPU，这是比普通张量属性更规范的做法：

```python
import torch
from torch import nn

class Batch_Norm(nn.Module):
    def __init__(self, num_features, num_dims):
        super().__init__()
        # num_dims 为 2 对应全连接层，为 4 对应卷积层
        shape = (1, num_features)
        if num_dims == 4:
            shape = (1, num_features, 1, 1)
        self.gamma = nn.Parameter(torch.ones(shape))
        self.beta = nn.Parameter(torch.zeros(shape))
        self.register_buffer('moving_mean', torch.zeros(shape))
        self.register_buffer('moving_var', torch.ones(shape))

    def forward(self, x):
        # 缓冲区会随模型移动设备，这里无需手动搬运
        y, self.moving_mean, self.moving_var = batch_norm(
            x, self.gamma, self.beta, self.moving_mean, self.moving_var,
            is_training=self.training)
        return y
```

`self.training` 由 `net.train()` / `net.eval()` 自动切换，所以这个自定义层可以直接嵌进 `nn.Sequential` 里，行为和内置层一致。

滑动方差初始化为 1、滑动均值初始化为 0，是为了让模型在训练早期、统计量还没累积好时也有一个合理的默认值（相当于先做恒等变换）。

## 2.3 与 PyTorch 内置层对照验证

写完之后最好做一次数值验证：给自定义层和 `nn.BatchNorm2d` 喂同一份输入，看输出是否一致。注意要把 momentum 的含义换算对齐——自定义版传 `momentum=0.9`，对应 PyTorch 的 `momentum=0.1`：

```python
torch.manual_seed(0)
x = torch.randn(8, 6, 10, 10)

custom = Batch_Norm(6, num_dims=4)
ref = nn.BatchNorm2d(6, momentum=0.1)  # 与自定义版本的 0.9 等价

custom.train()
ref.train()
print('训练模式最大误差:', (custom(x) - ref(x)).abs().max().item())

custom.eval()
ref.eval()
print('推理模式最大误差:', (custom(x) - ref(x)).abs().max().item())
```

实测输出：

```text
训练模式最大误差: 4.76837158203125e-07
推理模式最大误差: 0.00025653839111328125
```

训练模式的误差在浮点精度范围内，说明公式实现正确。推理模式残留约 $2.6\times10^{-4}$ 的差异，来自 PyTorch 更新 `running_var` 时使用的是**无偏方差**（除以 $m-1$），而自定义实现用的是有偏方差（除以 $m$），`eps` 两边都取 $1\times10^{-5}$，所以差异只来自这一处。对训练效果没有实质影响，知道来源即可。

## 2.4 用自定义层搭一个网络

把自定义的 `Batch_Norm` 插到卷积/全连接层和激活函数之间，并检查每一层的输出形状：

```python
net = nn.Sequential(
    nn.Conv2d(1, 6, kernel_size=5, padding=2),
    Batch_Norm(6, num_dims=4),
    nn.Sigmoid(),
    nn.AvgPool2d(kernel_size=2, stride=2),
    nn.Conv2d(6, 16, kernel_size=5),
    Batch_Norm(16, num_dims=4),
    nn.Sigmoid(),
    nn.AvgPool2d(kernel_size=2, stride=2),
    nn.Flatten(),
    nn.Linear(16 * 5 * 5, 120),
    Batch_Norm(120, num_dims=2),
    nn.Sigmoid(),
    nn.Linear(120, 84),
    Batch_Norm(84, num_dims=2),
    nn.Sigmoid(),
    nn.Linear(84, 10)
)
```

用一张 $1\times1\times28\times28$ 的假图片走一遍前向，各层输出形状如下：

```text
Conv2d          (1, 6, 28, 28)
Batch_Norm      (1, 6, 28, 28)
Sigmoid         (1, 6, 28, 28)
AvgPool2d       (1, 6, 14, 14)
Conv2d          (1, 16, 10, 10)
Batch_Norm      (1, 16, 10, 10)
Sigmoid         (1, 16, 10, 10)
AvgPool2d       (1, 16, 5, 5)
Flatten         (1, 400)
Linear          (1, 120)
Batch_Norm      (1, 120)
Sigmoid         (1, 120)
Linear          (1, 84)
Batch_Norm      (1, 84)
Sigmoid         (1, 84)
Linear          (1, 10)
```

可以看到 BN 不改变张量形状，它只是对每个通道的数值做重分布，所以可以像积木一样插在任何卷积层或全连接层后面。

# 三、PyTorch 的批量归一化层

实际项目中一般直接用官方实现，没必要手写。PyTorch 提供了三个版本，区别只在输入维度：

| 层 | 输入形状 | 适用场景 |
| --- | --- | --- |
| `nn.BatchNorm1d` | $(N, C)$ 或 $(N, C, L)$ | 全连接层输出、一维序列 |
| `nn.BatchNorm2d` | $(N, C, H, W)$ | 二维卷积输出 |
| `nn.BatchNorm3d` | $(N, C, D, H, W)$ | 三维卷积输出（视频、医学影像） |

主要参数：

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `num_features` | 必填 | 通道数 $C$，要和上一层输出对上 |
| `eps` | `1e-5` | 分母里的数值稳定项 |
| `momentum` | `0.1` | 新统计量的权重，越大跟得越快 |
| `affine` | `True` | 是否学习 $\gamma$、$\beta$ |
| `track_running_stats` | `True` | 是否维护滑动统计量 |

把 2.4 节的自定义层逐个替换成官方层，网络完全等价：

```python
net = nn.Sequential(
    nn.Conv2d(1, 6, kernel_size=5, padding=2),
    nn.BatchNorm2d(6),
    nn.Sigmoid(),
    nn.AvgPool2d(kernel_size=2, stride=2),
    nn.Conv2d(6, 16, kernel_size=5),
    nn.BatchNorm2d(16),
    nn.Sigmoid(),
    nn.AvgPool2d(kernel_size=2, stride=2),
    nn.Flatten(),
    nn.Linear(16 * 5 * 5, 120),
    nn.BatchNorm1d(120),
    nn.Sigmoid(),
    nn.Linear(120, 84),
    nn.BatchNorm1d(84),
    nn.Sigmoid(),
    nn.Linear(84, 10)
)
```

使用时有几个常见约定：

- **紧跟卷积/全连接层，放在激活函数之前**。这是原论文的用法，也是 `Conv → BN → ReLU` 这一经典组合的由来。放在激活之后也能训练，但主流做法是之前。
- **BN 层前面的卷积层可以不设偏置**。因为 BN 的第一步会减去均值，偏置会被完全抵消，后面的 $\beta$ 又承担了平移的作用，所以写成 `nn.Conv2d(..., bias=False)` 可以省掉冗余参数。
- **训练与推理必须切换模式**。`net.train()` / `net.eval()` 不仅影响 Dropout，也决定 BN 用哪套统计量，评估时忘了 `eval()` 是最常见的错误之一。
- **`num_features` 要和输入通道数一致**，`BatchNorm1d` 和 `BatchNorm2d` 不要混用；把 4D 张量直接喂给 `BatchNorm1d` 会按错误的维度统计。

# 四、在 LeNet 上添加 BN 并训练 FashionMNIST

## 4.1 数据集与预处理

FashionMNIST 包含 10 类服饰灰度图，训练集 60000 张、测试集 10000 张，每张图片为 $28\times28$。这里只做调整尺寸和转张量两步，不额外做归一化，正好可以观察 BN 自己处理尺度的能力：

```python
import torchvision

trans = torchvision.transforms.Compose([
    torchvision.transforms.Resize((28, 28)),
    torchvision.transforms.ToTensor()
])

train_ds = torchvision.datasets.FashionMNIST(
    root='data', train=True, transform=trans, download=True)
test_ds = torchvision.datasets.FashionMNIST(
    root='data', train=False, transform=trans, download=True)

batch_size = 256
train_iter = torch.utils.data.DataLoader(
    train_ds, batch_size, shuffle=True, num_workers=4)
test_iter = torch.utils.data.DataLoader(
    test_ds, batch_size, shuffle=False, num_workers=4)
```

## 4.2 带 BN 的 LeNet 结构

原始 LeNet 由两个卷积池化块和三个全连接层组成。加上 BN 之后，每个卷积层和全连接层后面都紧跟一个归一化层：

| 层 | 输出形状 | 说明 |
| --- | --- | --- |
| `Conv2d(1, 6, 5, padding=2)` | $(N,6,28,28)$ | 第一个卷积块 |
| `BatchNorm2d(6)` | $(N,6,28,28)$ | 按 6 个通道归一化 |
| `Sigmoid` | $(N,6,28,28)$ | 激活 |
| `AvgPool2d(2, 2)` | $(N,6,14,14)$ | 下采样 |
| `Conv2d(6, 16, 5)` | $(N,16,10,10)$ | 第二个卷积块 |
| `BatchNorm2d(16)` | $(N,16,10,10)$ | 按 16 个通道归一化 |
| `Sigmoid` | $(N,16,10,10)$ | 激活 |
| `AvgPool2d(2, 2)` | $(N,16,5,5)$ | 下采样 |
| `Flatten` | $(N,400)$ | 展平 |
| `Linear(400, 120)` | $(N,120)$ | 全连接 |
| `BatchNorm1d(120)` | $(N,120)$ | 按 120 个特征归一化 |
| `Sigmoid` | $(N,120)$ | 激活 |
| `Linear(120, 84)` | $(N,84)$ | 全连接 |
| `BatchNorm1d(84)` | $(N,84)$ | 按 84 个特征归一化 |
| `Sigmoid` | $(N,84)$ | 激活 |
| `Linear(84, 10)` | $(N,10)$ | 输出 10 类 logits |

对应的构建代码：

```python
from torch import nn

def build_lenet(use_bn=True):
    layers = [nn.Conv2d(1, 6, kernel_size=5, padding=2)]
    if use_bn:
        layers.append(nn.BatchNorm2d(6))
    layers += [nn.Sigmoid(), nn.AvgPool2d(kernel_size=2, stride=2),
               nn.Conv2d(6, 16, kernel_size=5)]
    if use_bn:
        layers.append(nn.BatchNorm2d(16))
    layers += [nn.Sigmoid(), nn.AvgPool2d(kernel_size=2, stride=2),
               nn.Flatten(), nn.Linear(16 * 5 * 5, 120)]
    if use_bn:
        layers.append(nn.BatchNorm1d(120))
    layers += [nn.Sigmoid(), nn.Linear(120, 84)]
    if use_bn:
        layers.append(nn.BatchNorm1d(84))
    layers += [nn.Sigmoid(), nn.Linear(84, 10)]
    return nn.Sequential(*layers)
```

## 4.3 训练与评估代码

完整的训练脚本如下，`evaluate_accuracy` 里显式调用 `net.eval()`，训练循环每轮开始再调回 `net.train()`：

```python
import torch
from torch import nn
from tqdm import tqdm


def evaluate_accuracy(data_iter, net, device):
    net.eval()  # 推理模式：BN 使用滑动统计量
    correct, total = 0, 0
    with torch.no_grad():
        for X, y in data_iter:
            X, y = X.to(device), y.to(device)
            y_hat = net(X).argmax(dim=1)
            correct += (y_hat == y).sum().item()
            total += y.shape[0]
    return correct / total


def train(net, train_iter, test_iter, num_epochs, lr, device):
    net.to(device)
    optimizer = torch.optim.SGD(net.parameters(), lr=lr)
    loss = nn.CrossEntropyLoss()
    for epoch in range(num_epochs):
        net.train()  # 训练模式：BN 使用批统计量并更新滑动统计量
        train_loss = torch.zeros((), device=device)
        train_correct, train_total = 0, 0
        pbar = tqdm(train_iter, desc=f'epoch {epoch + 1}/{num_epochs}', leave=False)
        for X, y in pbar:
            X, y = X.to(device), y.to(device)
            optimizer.zero_grad()
            y_hat = net(X)
            l = loss(y_hat, y)
            l.backward()
            optimizer.step()
            # l 是批内平均损失，乘样本数后按样本数累计才能得到全集平均
            train_loss += l.detach() * y.shape[0]
            train_correct += (y_hat.argmax(dim=1) == y).sum().item()
            train_total += y.shape[0]
            pbar.set_postfix(loss=f'{train_loss.item() / train_total:.4f}',
                             acc=f'{train_correct / train_total:.3f}')
        pbar.close()
        test_acc = evaluate_accuracy(test_iter, net, device)
        print(f'epoch {epoch + 1}, '
              f'loss {train_loss.item() / train_total:.4f}, '
              f'train acc {train_correct / train_total:.3f}, '
              f'test acc {test_acc:.3f}')


device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
net = build_lenet(use_bn=True)

# 卷积层和全连接层用 Xavier 初始化，偏置置零
for layer in net:
    if isinstance(layer, (nn.Conv2d, nn.Linear)):
        nn.init.xavier_uniform_(layer.weight)
        nn.init.zeros_(layer.bias)

train(net, train_iter, test_iter, num_epochs=10, lr=0.9, device=device)
```

如果想改用自定义的 `Batch_Norm`，只要把 `nn.BatchNorm2d(6)` 换成 `Batch_Norm(6, num_dims=4)`、`nn.BatchNorm1d(120)` 换成 `Batch_Norm(120, num_dims=2)` 即可，训练流程完全不用改。

## 4.4 实验结果对比

为了看清 BN 的作用，用同一套数据、同样的 Xavier 初始化和 SGD，跑三组配置，各训练 10 轮：

- 普通 LeNet，学习率 0.1；
- 普通 LeNet，学习率 0.9；
- 加 BN 的 LeNet，学习率 0.9。

结果如下（每轮约 2.5~6.5 秒，单次运行会有几个百分点的波动）：

| 配置 | 第 1 轮 loss | 第 1 轮 test acc | 第 10 轮 train acc | 第 10 轮 test acc | 最佳 test acc |
| --- | --- | --- | --- | --- | --- |
| 普通 LeNet，lr=0.1 | 2.3060 | 0.100 | 0.618 | 0.617 | 0.617 |
| 普通 LeNet，lr=0.9 | 2.3101 | 0.210 | 0.819 | 0.815 | 0.815 |
| **LeNet + BN，lr=0.9** | **0.7025** | **0.679** | **0.907** | **0.883** | **0.883** |

逐轮走势（test acc）：

```text
epoch      1      2      3      4      5      6      7      8      9     10
plain lr0.1  0.100  0.100  0.100  0.100  0.193  0.238  0.404  0.534  0.586  0.617
plain lr0.9  0.210  0.577  0.706  0.707  0.647  0.764  0.782  0.785  0.783  0.815
BN    lr0.9  0.679  0.590  0.823  0.845  0.849  0.882  0.831  0.844  0.861  0.883
```

从数字里可以读出几件事：

1. **BN 让大学习率真正可用。** 普通 LeNet 在 lr=0.9 时前几轮明显不稳，第 5 轮 test acc 甚至从 0.707 掉到 0.647；BN 版本同样用 0.9，第 1 轮就有 0.679，第 3 轮已到 0.823，整个训练过程平稳得多。
2. **收敛速度明显更快。** 普通 LeNet 在 lr=0.1 下前 4 轮几乎停在 0.100，loss 也一直在 2.3 附近，说明 Sigmoid 在初始阶段已经比较饱和、梯度很小；BN 版本第 1 轮的 loss 就从 2.31 降到 0.70，第 10 轮 test acc 达到 0.883，相当于用更少的轮次换到了更高的精度。
3. **BN 不能消除过拟合。** BN 版本训练准确率 0.907、测试 0.883，已经出现一点差距；靠 BN 的噪声正则只能缓解，想继续提升还是得靠数据增强、权重衰减或更多数据。

## 4.5 实践中的注意事项

- **batch 不能太小。** batch size 为 256 时统计量比较可靠；如果降到 4、8，方差估计噪声很大，BN 的收益会明显缩水，这时可以考虑 GroupNorm 或 LayerNorm。
- **小心最后一个不完整的 batch。** 如果某个 batch 只剩 1 个样本，批内方差为 0，标准化会退化成减去自身，训练容易出问题。可以在 `DataLoader` 里设置 `drop_last=True`，或者保证每个 batch 的样本数都不少于 2（这里 60000 除以 256 余 96，最后一个 batch 有 96 个样本，不会触发）。
- **评估前一定 `net.eval()`。** 忘记切换时 BN 会拿测试 batch 的统计量做标准化，结果随 batch 组成变化，指标不可复现。
- **保存模型不用额外处理。** `running_mean`、`running_var` 通过 `register_buffer` 注册，会自动进入 `state_dict`，加载后推理行为与训练结束时一致；如果手写普通张量属性则不会被保存。
- **BN 前面的层可以关掉偏置。** 偏置会被减均值抵消，$\beta$ 又会加回来，写成 `bias=False` 更省参数，也更符合常规写法。

# 五、小结

批量归一化把“每层输入分布稳定”这件事做成了一个可学习的层：训练时用当前 batch 的均值方差标准化，并用滑动平均记录长期统计量；推理时改用滑动统计量。它不改变张量形状，因此可以像积木一样插在卷积层、全连接层之后，配合 $\gamma$、$\beta$ 保留网络的表达能力。

从零实现一遍能看清三个关键点：统计量按通道求、训练与推理走不同分支、滑动平均的更新方向（以及它和 PyTorch `momentum` 含义相反这个小陷阱）。在 LeNet + FashionMNIST 的实验中，加入 BN 后用 0.9 的学习率训练 10 轮，测试准确率达到 0.883，而同样学习率下的普通 LeNet 只有 0.815，前几轮还出现明显震荡——这正是 BN 最直观的价值：让更大的学习率变得可用，让收敛更快、更稳。
