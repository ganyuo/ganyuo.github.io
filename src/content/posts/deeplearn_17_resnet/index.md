---
title: 'PyTorch深度学习-ResNet'
published: 2026-12-11 18:50:00
category: 学习笔记
tags: [学习笔记,深度学习,PyTorch,ResNet]
series: "PyTorch深度学习"
description: 从深层网络的退化问题出发，梳理残差块与快捷连接的设计思路，给出残差网络的 PyTorch 实现，并在 Fashion-MNIST 上完成训练与评估。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 运行环境：PyTorch 2.14.0（ROCm 10.1 构建）、torchvision 0.29.0，显卡为 AMD Radeon 860M，数据集为 Fashion-MNIST。

# 一、残差网络介绍

## 1.1 深层网络为什么会退化

直觉上，网络越深，能表达的函数类越丰富，效果应该越好。但实验中发现了一个反直觉的现象：当网络深度超过某个临界点后，**训练误差**不降反升。注意这里说的是训练误差，不是测试误差，所以并非过拟合，而是优化本身出了问题。这一现象被称为**退化问题**（degradation problem）。

退化问题之所以反常，是因为深层网络本没有理由比浅层网络“多学坏东西”。假设在浅层网络上再堆叠若干层，只要这些新增层学到**恒等映射**（identity mapping，即输出等于输入），深层网络的效果至少应该和浅层网络持平。可现实是，让一堆卷积层和激活函数去拟合恒等映射 $H(x) = x$ 相当困难，非线性层更容易把原本有用的特征破坏掉。

## 1.2 从“学映射”改为“学残差”

残差网络（Residual Network，ResNet）的核心想法是换一个优化目标。设希望某几层学到的理想映射为 $H(x)$，与其让这些层直接拟合 $H(x)$，不如让它们拟合残差：

$$
F(x) = H(x) - x
$$

于是原始映射变成：

$$
H(x) = F(x) + x
$$

这样改动的妙处在于：如果最优映射接近恒等映射，那么把残差 $F(x)$ 压到 0 远比用非线性层拼出恒等映射容易，因为只要把卷积核权重推向 0 即可。换句话说，残差学习把“学习一个完整的映射”降级成了“学习一个偏离量”，优化难度大幅下降。

## 1.3 残差块的结构

残差学习的基本单元是**残差块**（residual block），它由两条路径组成：

- **主路径**：`3×3 卷积 → BN → ReLU → 3×3 卷积 → BN`，负责学习残差 $F(x)$；
- **捷径**（shortcut / skip connection）：把输入 $x$ 原封不动地跨过主路径，直接与主路径的输出逐元素相加。

相加之后再经过一次 ReLU 激活，得到残差块的输出：

$$
y = \mathrm{ReLU}\big(F(x) + x\big)
$$

下图是一个残差块内部的数据流：

```mermaid
flowchart LR
    X["输入 x"] --> C1["3x3 卷积"]
    C1 --> B1["BN"]
    B1 --> R1["ReLU"]
    R1 --> C2["3x3 卷积"]
    C2 --> B2["BN"]
    X -->|"捷径 shortcut"| ADD["逐元素相加"]
    B2 --> ADD
    ADD --> R2["ReLU"]
    R2 --> Y["输出 y"]
```

这条捷径是关键。它让梯度在反向传播时多了一条几乎无损的通路：梯度可以沿捷径直接流回浅层，而不必穿过一串卷积和激活。这也是残差网络能够训练到上百层甚至上千层的重要原因。

## 1.4 维度不一致时的 1×1 卷积

逐元素相加要求两条路径的输出形状完全一致。但在网络里，我们经常需要降低特征图分辨率、增加通道数，这时输入 $x$ 和主路径输出 $F(x)$ 的形状就对不上了。

解决办法是在捷径上引入一个 `1×1` 卷积（步长与主路径保持一致），把 $x$ 投影到目标形状：

$$
y = \mathrm{ReLU}\big(F(x) + W_s x\big)
$$

其中 $W_s$ 就是那个 `1×1` 卷积的权重。当形状本来就一致时，捷径直接做恒等映射，不引入任何额外参数；形状不一致时才启用这个投影。实践中通常在**每个 stage 的第一个残差块**（需要下采样或升通道的那个）上打开它。

## 1.5 整体网络结构

一个完整的残差网络由三部分组成：

1. **主干**（stem）：一个大卷积核加大池化，快速把空间尺寸压下来、把通道数提上去；
2. **四个 stage**：每个 stage 由若干个残差块堆叠而成，stage 之间通道数翻倍、空间尺寸减半；
3. **分类头**：全局平均池化把特征图压成一个向量，再接全连接层输出类别得分。

以单通道输入、`64/128/256/512` 四个 stage、每个 stage 两个残差块的结构为例，逐层输出形状如下：

| 层 | 输出形状 |
| --- | --- |
| Conv2d（7×7，stride 2） | `[1, 64, 14, 14]` |
| BatchNorm2d + ReLU | `[1, 64, 14, 14]` |
| MaxPool2d（3×3，stride 2） | `[1, 64, 7, 7]` |
| Residual（64→64） | `[1, 64, 7, 7]` |
| Residual（64→64） | `[1, 64, 7, 7]` |
| Residual（64→128，stride 2） | `[1, 128, 4, 4]` |
| Residual（128→128） | `[1, 128, 4, 4]` |
| Residual（128→256，stride 2） | `[1, 256, 2, 2]` |
| Residual（256→256） | `[1, 256, 2, 2]` |
| Residual（256→512，stride 2） | `[1, 512, 1, 1]` |
| Residual（512→512） | `[1, 512, 1, 1]` |
| AdaptiveAvgPool2d((1, 1)) | `[1, 512, 1, 1]` |
| Flatten + Linear(512, 10) | `[1, 10]` |

---

# 二、残差网络的 PyTorch 实现

## 2.1 残差块

把上面描述的结构翻译成代码，只需要注意三点：主路径的两个卷积、可选的 `1×1` 投影、以及相加后的 ReLU。

```python
import torch
from torch import nn


class Residual(nn.Module):
    """残差块：主路径学残差，捷径把输入直接加回来"""

    def __init__(self, input_channels, num_channels,
                 use_1x1conv=False, strides=1):
        super().__init__()
        # 主路径的第一个卷积负责调整通道数和空间尺寸
        self.conv1 = nn.Conv2d(input_channels, num_channels,
                               kernel_size=3, padding=1, stride=strides)
        self.conv2 = nn.Conv2d(num_channels, num_channels,
                               kernel_size=3, padding=1)
        # 形状不一致时，用 1x1 卷积在捷径上做投影
        if use_1x1conv:
            self.conv3 = nn.Conv2d(input_channels, num_channels,
                                   kernel_size=1, stride=strides)
        else:
            self.conv3 = None
        self.bn1 = nn.BatchNorm2d(num_channels)
        self.bn2 = nn.BatchNorm2d(num_channels)

    def forward(self, x):
        y = self.conv1(x)
        y = self.bn1(y)
        y = nn.functional.relu(y)
        y = self.conv2(y)
        y = self.bn2(y)
        # 捷径分两种情况：恒等映射或 1x1 投影
        if self.conv3:
            x = self.conv3(x)
        y += x
        return nn.functional.relu(y)
```

几个细节值得记一下：

- `conv1` 同时承担了改变通道数和下采样（`stride=2`）的任务，因此 `conv2` 不需要再改形状；
- 相加放在 BN 之后、ReLU 之前，这是原始论文的做法，能让捷径上的信号保持干净；
- `use_1x1conv` 和 `strides` 两个开关配合使用，才能保证 `y += x` 时形状永远匹配。

## 2.2 组装完整网络

有了残差块，整个网络用 `nn.Sequential` 顺序拼起来即可。这里针对 28×28 的灰度图把主干缩小了一些：`7×7` 卷积的步长设为 2，输出 `14×14`，再经过一次最大池化变成 `7×7`，避免一开始就把特征图压得太平。

```python
net = nn.Sequential(
    # 主干：快速降低分辨率、提升通道数
    nn.Conv2d(1, 64, kernel_size=7, stride=2, padding=3),
    nn.BatchNorm2d(64),
    nn.ReLU(),
    nn.MaxPool2d(kernel_size=3, stride=2, padding=1),
    # stage 1：保持 64 通道，尺寸不变
    Residual(64, 64, use_1x1conv=False, strides=1),
    Residual(64, 64, use_1x1conv=False, strides=1),
    # stage 2：通道翻倍，尺寸减半
    Residual(64, 128, use_1x1conv=True, strides=2),
    Residual(128, 128, use_1x1conv=False, strides=1),
    # stage 3
    Residual(128, 256, use_1x1conv=True, strides=2),
    Residual(256, 256, use_1x1conv=False, strides=1),
    # stage 4
    Residual(256, 512, use_1x1conv=True, strides=2),
    Residual(512, 512, use_1x1conv=False, strides=1),
    # 分类头
    nn.AdaptiveAvgPool2d((1, 1)),
    nn.Flatten(),
    nn.Linear(512, 10)
)
```

可以用一个假输入把每层形状打出来，确认维度在每一段都对得上：

```python
x = torch.rand(size=(1, 1, 28, 28))
# 切到 eval 模式，让 BN 使用滑动统计量且不更新它
net.eval()
with torch.no_grad():
    for layer in net:
        x = layer(x)
        print(layer.__class__.__name__, 'output shape:\t', x.shape)
net.train()  # 恢复训练模式
```

打印结果与 1.5 节的表格一致。`AdaptiveAvgPool2d((1, 1))` 的好处是无论输入分辨率怎么变，输出都会被压成 `1×1`，后面接全连接层时不用手算特征维度。

## 2.3 权重初始化

卷积层和全连接层用 Xavier 均匀初始化，偏置置零。残差网络里大量使用 BN，初始化其实没那么敏感，但统一的初始化能让训练初期更稳定：

```python
for layer in net.modules():
    if isinstance(layer, nn.Conv2d) or isinstance(layer, nn.Linear):
        nn.init.xavier_uniform_(layer.weight)
        nn.init.zeros_(layer.bias)
```

---

# 三、在 Fashion-MNIST 上训练残差网络

## 3.1 数据集

Fashion-MNIST 是替代手写数字 MNIST 的图像分类数据集，规模完全一致，但难度更高：

- 训练集 60000 张，测试集 10000 张；
- 每张图是 `28×28` 的灰度图，单通道；
- 共 10 个类别，包括 T 恤、裤子、套头衫、连衣裙、外套、凉鞋、衬衫、运动鞋、包、短靴。

图片已经统一到 `28×28`，所以 `Resize` 这一步其实可以省略，但保留它，后面接入数据增强时会更自然。

## 3.2 加载数据

```python
import torchvision


trans = torchvision.transforms.Compose([
    torchvision.transforms.Resize((28, 28)),
    torchvision.transforms.ToTensor()  # 同时把像素缩放到 [0, 1]
])

mnist_train = torchvision.datasets.FashionMNIST(
    root="data", train=True, transform=trans, download=True)
mnist_test = torchvision.datasets.FashionMNIST(
    root="data", train=False, transform=trans, download=True)

batch_size = 256
train_iter = torch.utils.data.DataLoader(
    mnist_train, batch_size, shuffle=True, num_workers=4)
test_iter = torch.utils.data.DataLoader(
    mnist_test, batch_size, shuffle=False, num_workers=4)
```

训练集要打乱，测试集不需要；`num_workers=4` 让多个进程并行读数据，避免 GPU 等 CPU。

## 3.3 评估与训练函数

先写一个独立的准确率评估函数。评估时必须调用 `net.eval()`，否则 BN 会继续用当前 batch 的统计量，结果会偏乐观；同时用 `torch.no_grad()` 关掉梯度记录，省显存也更快。

```python
def evaluate_accuracy(data_iter, net, device=None):
    if isinstance(net, torch.nn.Module):
        net.eval()  # 评估模式
        if device is None:
            device = next(iter(net.parameters())).device
        else:
            net.to(device)
    correct = torch.zeros((), dtype=torch.float32, device=device)
    total = 0
    with torch.no_grad():
        for x, y in data_iter:
            x, y = x.to(device), y.to(device)
            y_hat = net(x).argmax(dim=1)
            correct += (y_hat == y).sum()
            total += y.shape[0]
    if total == 0:
        print("Warning: 预测样本总数为0，无法计算准确率。")
        return 0.0
    return correct.cpu().item() / total
```

训练循环本身很标准：取一个 batch、前向、算损失、反向、更新参数。这里用 SGD 优化交叉熵损失，并用 `tqdm` 显示进度：

```python
from tqdm import tqdm


def train(net, train_iter, test_iter, num_epochs, lr, device=None):
    if isinstance(net, torch.nn.Module):
        if device is None:
            device = next(iter(net.parameters())).device
        else:
            net.to(device)
    print("training on", device)
    optimizer = torch.optim.SGD(net.parameters(), lr=lr)
    loss = nn.CrossEntropyLoss()

    for epoch in range(num_epochs):
        net.train()
        train_loss = torch.zeros((), dtype=torch.float32, device=device)
        train_acc = torch.zeros((), dtype=torch.float32, device=device)
        train_total = 0

        pbar = tqdm(train_iter, desc=f'epoch {epoch + 1}/{num_epochs}',
                    leave=False, disable=None)
        for x, y in pbar:
            x, y = x.to(device), y.to(device)
            optimizer.zero_grad()
            y_hat = net(x)
            l = loss(y_hat, y)
            l.backward()
            optimizer.step()

            # 交叉熵返回的是批内平均值，乘样本数后才能按样本数加权累计
            train_loss += l * y.shape[0]
            train_acc += (y_hat.argmax(dim=1) == y).sum()
            train_total += y.shape[0]

            pbar.set_postfix(loss=f'{train_loss.cpu().item() / train_total:.4f}',
                             acc=f'{train_acc.cpu().item() / train_total:.3f}')
        pbar.close()

        test_acc = evaluate_accuracy(test_iter, net)
        print(f'epoch {epoch + 1}, '
              f'loss {train_loss.cpu().item() / train_total:.4f}, '
              f'train acc {train_acc.cpu().item() / train_total:.3f}, '
              f'test acc {test_acc:.3f}')
```

有一个容易写错的地方：`nn.CrossEntropyLoss` 默认对 batch 求平均，直接累加 `l` 会在最后一个不满 batch 上产生偏差，所以要先乘上 `y.shape[0]` 再累加，最后除以总样本数。

## 3.4 开始训练

超参数如下：SGD 学习率 `0.1`，batch size `256`，训练 `10` 个 epoch，损失函数为交叉熵。设备自动选择，有 GPU 就用 GPU。

```python
lr = 0.1
num_epochs = 10
device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
train(net, train_iter, test_iter, num_epochs, lr, device)
```

在 AMD Radeon 860M 上实际跑完 10 个 epoch，结果如下：

| Epoch | 训练损失 | 训练准确率 | 测试准确率 |
| --- | --- | --- | --- |
| 1 | 0.7540 | 0.769 | 0.841 |
| 2 | 0.3295 | 0.875 | 0.834 |
| 3 | 0.2788 | 0.895 | 0.736 |
| 4 | 0.2472 | 0.907 | 0.881 |
| 5 | 0.2214 | 0.917 | 0.871 |
| 6 | 0.2013 | 0.923 | 0.888 |
| 7 | 0.1860 | 0.928 | 0.889 |
| 8 | 0.1674 | 0.936 | 0.878 |
| 9 | 0.1533 | 0.942 | 0.874 |
| 10 | 0.1424 | 0.946 | 0.835 |

## 3.5 结果分析

把 10 个 epoch 的曲线连起来看，能读出几件事。

**收敛速度很快。** 第一个 epoch 结束时测试准确率就到了 `0.841`，第 4 个 epoch 已经冲到 `0.881`。这说明残差结构配合 BN，确实能让梯度顺畅地传到浅层，网络一开始就处在有效学习的轨道上，而不是像早期深层网络那样卡在很低的准确率上反复挣扎。

**最好的结果出现在第 7 个 epoch**，测试准确率 `0.889`。此后训练准确率继续从 `0.928` 爬到 `0.946`，损失从 `0.1860` 降到 `0.1424`，但测试准确率反而回落到 `0.835`。训练集越学越好、测试集却变差，这是典型的**过拟合**信号：模型开始记住训练样本的细节，而不是学习可泛化的特征。

**第 3 个 epoch 的 `0.736` 是一个异常低点。** 它前后两个 epoch 分别是 `0.834` 和 `0.881`，单独掉下去一次，并不是模型能力真的大幅回退。比较可能的原因是：评估时 BN 使用的是滑动平均得到的均值和方差，而训练早期这些统计量还在快速变化，尚未稳定，于是评估结果出现了不小的抖动。这也提醒我们，在训练刚开始的阶段，单次评估的数值不必过度解读。

针对上面观察到的过拟合，可以尝试以下几个方向：

- **数据增强**：给训练集加上 `RandomHorizontalFlip()`、`RandomCrop(28, padding=4)` 之类的变换，Fashion-MNIST 里衣服和鞋子的左右翻转是合理的，能显著增加样本多样性；
- **权重衰减**：在优化器里加 `weight_decay=5e-4`，抑制权重变得过大；
- **学习率衰减**：`lr=0.1` 对这个小数据集偏大，可以在若干 epoch 后用 `MultiStepLR` 或 `CosineAnnealingLR` 把学习率降下来，让模型在后半程做更精细的调整；
- **早停**：既然第 7 个 epoch 就是最优点，完全可以在测试准确率连续几个 epoch 不提升时提前结束训练，既省时间又避免过拟合。

另外，这个网络的参数量对于 `28×28` 的灰度图其实偏大（主干一上来就是 64 通道、`7×7` 卷积），这也是过拟合的原因之一。如果追求更高的测试准确率，可以适当减小通道数，或者把 stage 里的残差块数量调少一些。

---

# 四、小结

- 残差网络要解决的不是过拟合，而是深层网络的**退化问题**，即训练误差随深度增加反而上升；
- 核心手段是**残差学习 + 快捷连接**：让堆叠层只学残差 $F(x)$，输出为 $y = \mathrm{ReLU}(F(x) + x)$，恒等映射变得容易优化，梯度也有了直通路径；
- 形状不一致时，在捷径上用 `1×1` 卷积做投影，保证相加合法；
- 在 PyTorch 中实现时，一个 `Residual` 模块加上 `nn.Sequential` 就能拼出完整网络，配合 BN、全局平均池化和 Xavier 初始化即可稳定训练；
- 在 Fashion-MNIST 上，这套结构只需要 10 个 epoch 就能拿到相当高的准确率，验证了残差结构在中小规模任务上的有效性。
