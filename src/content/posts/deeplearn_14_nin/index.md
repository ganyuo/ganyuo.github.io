---
title: 'PyTorch深度学习-NiN'
published: 2026-12-09 15:12:46
category: 学习笔记
tags: [学习笔记,深度学习,PyTorch,NiN,CNN]
series: "PyTorch深度学习"
description: 梳理 NiN（Network In Network）的设计动机与两个核心部件，即 mlpconv 块与全局平均池化；用 PyTorch 从零实现 NiN，并在 Fashion-MNIST 上训练 10 轮，同时分析训练中途 loss 变成 NaN 的原因与修复方案。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 环境：PyTorch + torchvision + tqdm，单卡 CUDA 训练；数据集 Fashion-MNIST，输入统一缩放到 224×224，batch size 128，SGD，学习率 0.05，训练 10 轮。

| 章节 | 内容 |
| --- | --- |
| 一 | NiN 的提出背景、mlpconv 块与全局平均池化 |
| 二 | 用 PyTorch 实现 NiN，推导各层形状与参数量 |
| 三 | 在 Fashion-MNIST 上训练，记录并分析结果 |
| 四 | 小结与延伸阅读 |

---

# 一、NiN 网络简介

NiN（Network In Network）由新加坡国立大学的 Min Lin、Qiang Chen、Shuicheng Yan 在 2013 年提出（ICLR 2014）。它的出发点是**改造卷积神经网络中两个“又大又笨”的部分**：跟在卷积层后面的全连接层，以及线性卷积本身表达能力的不足。整篇论文只有两个核心部件，却深刻影响了此后几乎所有主流网络。

## 1.1 从全连接层的问题说起

以 AlexNet 为例，卷积部分结束后，特征图被展平送进三层全连接层，其中仅第一层就有 $4096 \times 9216 \approx 3.8 \times 10^7$ 个参数，占整个网络参数量的六成以上。这带来三个问题：

- **参数爆炸**：全连接层的参数量与特征图的空间尺寸 $H \times W$ 成正比，输入分辨率一提高就会失控。
- **丢失空间结构**：展平操作把二维特征图压成一维向量，位置信息被打散，模型对平移的鲁棒性变差。
- **容易过拟合**：巨大的参数量使网络必须依赖 Dropout 等正则化手段才能收敛，训练也更慢。

NiN 的思路很直接：既然全连接层是“在每个位置上做一次线性变换”，那不如把这个变换换成**在卷积层上原地完成的、带非线性的微型网络**，从而把全连接层彻底去掉。

## 1.2 用 1×1 卷积代替全连接：mlpconv 块

NiN 定义的基本单元叫 **mlpconv 块**（也常直接叫 NiN 块）。它的结构是：先做一次普通卷积得到一组特征图，再接**两个 1×1 卷积**，每一层后都跟 ReLU。

下图是一个 NiN 块的内部数据流。

```mermaid
flowchart LR
    X["输入 C_in×H×W"] --> C["普通卷积 k×k → C_out"]
    C --> R1["ReLU"]
    R1 --> P1["1×1 卷积 C_out→C_out"]
    P1 --> R2["ReLU"]
    R2 --> P2["1×1 卷积 C_out→C_out"]
    P2 --> R3["ReLU"]
    R3 --> Y["输出 C_out×H'×W'"]
```

把 $k \times k$ 卷积的核尺寸写成 1 时，1×1 卷积做的事情就很清楚了。对特征图上的每个空间位置 $(i, j)$，它把 $C_{\text{in}}$ 维的通道向量线性映射成 $C_{\text{out}}$ 维：

$$
a_{i,j,k} = \sigma\!\left( b_k + \sum_{c=1}^{C_{\text{in}}} w_{k,c}\, x_{i,j,c} \right)
$$

这恰好就是**作用在通道维度上的一个全连接层**，只不过权重在所有空间位置之间共享。正因为共享，它的参数量只有 $C_{\text{in}} \times C_{\text{out}} + C_{\text{out}}$，与 $H$、$W$ 完全无关。

一个 NiN 块因此等价于“在同一个感受野内堆叠三层感知机”：

$$
z = \mathrm{ReLU}\Big( W_3 * \mathrm{ReLU}\big( W_2 * \mathrm{ReLU}(W_1 * x + b_1) + b_2 \big) + b_3 \Big)
$$

这种设计的收益有三点：

1. **增强非线性**：普通卷积只有一个线性映射加一个激活，NiN 块在同一感受野上叠了三次非线性，能拟合更复杂的函数。
2. **跨通道信息融合**：1×1 卷积把不同通道的特征线性组合，实现通道间的交互。
3. **通道升降维**：把 1×1 卷积当作“逐位置的全连接层”来用，可以在不改变空间尺寸的前提下自由调整通道数，这也是后来 ResNet bottleneck、MobileNet 点卷积的雏形。

## 1.3 全局平均池化：把分类器也砍掉

去掉了中间的全连接层，NiN 连最后的分类器也不留。做法是让最后一个 NiN 块直接输出**和类别数相同的通道数**（例如 10 类就输出 10 个通道），然后对每个通道的特征图求全局平均值，得到 10 个得分：

$$
y_k = \frac{1}{H \cdot W} \sum_{i=1}^{H} \sum_{j=1}^{W} x_{i,j,k}, \qquad k = 1, \dots, K
$$

这一步就是**全局平均池化**(global average pooling)，对应 PyTorch 里的 `nn.AdaptiveAvgPool2d((1, 1))`，再用 `nn.Flatten()` 拉成向量。

它的好处是：

- **零参数**：相比一个 $10 \times 4096$ 的全连接层，GAP 一个参数都没有。
- **天然抗过拟合**：没有需要学习的权重，也就不需要靠大量 Dropout 来压制过拟合。
- **可解释性**：每个通道被强制“解释”为某个类别的响应图，本质上是早期的类激活映射（CAM）思想。

代价是**收敛更慢**：没有全连接层那种强拟合能力，网络往往需要更多轮次才能把损失压下去。论文中也指出，NiN 在训练早期精度上升得比 AlexNet 慢，但最终效果更好。

## 1.4 整体结构

把若干个 NiN 块串起来，块与块之间用最大池化降采样，就是完整的 NiN。下面这张图是本文实现所用结构的整体走向（通道数与卷积参数取自下一节的代码）。

```mermaid
flowchart TD
    A["输入 1×224×224"] --> B["NiN 块 1：1→96，11×11 卷积"]
    B --> B1["1×1 卷积 ×2"]
    B1 --> C["最大池化 3×3/2"]
    C --> D["NiN 块 2：96→256，5×5 卷积"]
    D --> D1["1×1 卷积 ×2"]
    D1 --> E["最大池化 3×3/2"]
    E --> F["NiN 块 3：256→384，3×3 卷积"]
    F --> F1["1×1 卷积 ×2"]
    F1 --> G["最大池化 3×3/2"]
    G --> H["Dropout p=0.5"]
    H --> I["NiN 块 4：384→10，3×3 卷积"]
    I --> I1["1×1 卷积 ×2"]
    I1 --> J["全局平均池化 → 1×1"]
    J --> K["Flatten → 10 维得分"]
```

与 AlexNet 对照着看会更清楚：前三个 NiN 块对应 AlexNet 的三段卷积特征提取，只是每段内部换成了“卷积 + 两个 1×1 卷积”；最后的全连接分类器被 GAP 取代。

## 1.5 影响与局限

NiN 本身没有被大规模工业部署，但它的两个思想几乎成了现代卷积网络的标准配置：

- 1×1 卷积：GoogLeNet 的 Inception 模块、ResNet 的 bottleneck 结构、MobileNet 的深度可分离卷积中的点卷积、SENet 的通道注意力，都建立在 1×1 卷积之上。
- 全局平均池化：从 GoogLeNet 起，绝大多数分类网络都用 GAP 替代了末尾的全连接层。

局限也很明显：1×1 卷积虽然便宜，但堆叠三层会显著增加**层数与访存开销**，在小分辨率输入上并不划算；而 GAP 在训练初期收敛偏慢，对学习率等超参更敏感。

---

# 二、用 PyTorch 实现 NiN

## 2.1 环境准备

只需要三个库：`torch` 负责张量与自动求导，`torchvision` 提供数据集和图像变换，`tqdm` 用来打印训练进度条。

```python
import torch
import torchvision
from torch import nn
from tqdm import tqdm
```

## 2.2 定义 NiN 块

按照 1.2 节的结构，一个 NiN 块就是“普通卷积 + ReLU + 1×1 卷积 + ReLU + 1×1 卷积 + ReLU”，用 `nn.Sequential` 包起来即可，这样它自身就能当作一层放进更大的 `Sequential` 里。

```python
def nin_block(in_channels, out_channels, kernel_size, strides, padding):
    """NiN 块(mlpconv 块)：普通卷积后接两个 1×1 卷积"""
    return nn.Sequential(
        nn.Conv2d(in_channels, out_channels, kernel_size, strides, padding), nn.ReLU(),
        nn.Conv2d(out_channels, out_channels, kernel_size=1), nn.ReLU(),
        nn.Conv2d(out_channels, out_channels, kernel_size=1), nn.ReLU()
    )
```

注意两个 1×1 卷积都不加 padding、步长为 1，因此**不改变特征图的空间尺寸**，只改变通道数，这正是“逐位置全连接”的语义。

## 2.3 组装完整网络

```python
net = nn.Sequential(
    nin_block(1, 96, kernel_size=11, strides=4, padding=0),
    nn.MaxPool2d(kernel_size=3, stride=2),
    nin_block(96, 256, kernel_size=5, strides=1, padding=2),
    nn.MaxPool2d(kernel_size=3, stride=2),
    nin_block(256, 384, kernel_size=3, strides=1, padding=1),
    nn.MaxPool2d(kernel_size=3, stride=2),
    nn.Dropout(0.5),
    nin_block(384, 10, kernel_size=3, strides=1, padding=1),
    nn.AdaptiveAvgPool2d((1, 1)),
    nn.Flatten()
)
```

几处设计值得说明：

- 第一个 NiN 块用 **11×11、步长 4** 的大卷积，是为了模仿 AlexNet 在 224×224 输入上的快速降采样，一步就把 224 压到 54。
- 后两个块分别用 5×5(padding=2) 和 3×3(padding=1)，保证空间尺寸不变，方便用同一个池化模板衔接。
- **Dropout 放在第三个块之后**，因为前三个块负责特征提取，最后的块直接产出类别通道，中间加 dropout 更能抑制过拟合。
- 最后一个块的输出通道数直接等于类别数 10，紧接着就是 GAP + Flatten，没有任何全连接层。

## 2.4 形状推导与参数量

在网络开始训练前，先用一个 $1 \times 1 \times 224 \times 224$ 的随机张量把每层形状打印出来，这是排查维度错误最省事的办法。

```python
x = torch.rand(size=(1, 1, 224, 224))
for layer in net:
    x = layer(x)
    print(layer.__class__.__name__, 'output shape:\t', x.shape)
```

手工推导也能得到同样结果。带 padding 的卷积输出尺寸为

$$
H_{\text{out}} = \left\lfloor \frac{H_{\text{in}} + 2p - k}{s} \right\rfloor + 1
$$

逐层代入后得到：

| 层 | 输出形状 | 说明 |
| --- | --- | --- |
| NiN 块 1 | $1 \times 96 \times 54 \times 54$ | $(224 - 11)/4 + 1 = 54$ |
| 最大池化 | $1 \times 96 \times 26 \times 26$ | $(54 - 3)/2 + 1 = 26$ |
| NiN 块 2 | $1 \times 256 \times 26 \times 26$ | 5×5、padding 2，尺寸不变 |
| 最大池化 | $1 \times 256 \times 12 \times 12$ | $(26 - 3)/2 + 1 = 12$ |
| NiN 块 3 | $1 \times 384 \times 12 \times 12$ | 3×3、padding 1，尺寸不变 |
| 最大池化 | $1 \times 384 \times 5 \times 5$ | $(12 - 3)/2 + 1 = 5$ |
| Dropout | $1 \times 384 \times 5 \times 5$ | 只随机置零，不改形状 |
| NiN 块 4 | $1 \times 10 \times 5 \times 5$ | 通道数降到类别数 |
| 自适应平均池化 | $1 \times 10 \times 1 \times 1$ | 每个通道取全局均值 |
| Flatten | $1 \times 10$ | 得到 10 个类别得分 |

参数量同样可以算清楚。每个 NiN 块包含一个 $k \times k$ 卷积和两个 1×1 卷积：

| NiN 块 | k×k 卷积参数 | 两个 1×1 卷积参数 | 块内合计 |
| --- | --- | --- | --- |
| 1→96 | 11 712 | 18 624 | 30 336 |
| 96→256 | 614 656 | 131 584 | 746 240 |
| 256→384 | 885 120 | 295 680 | 1 180 800 |
| 384→10 | 34 570 | 220 | 34 790 |
| **总计** | | | **1 992 166** |

整个网络只有约 199 万参数，不到 AlexNet（约 6200 万）的三十分之一，其中近六成集中在第三个块的 3×3 卷积上。这说明 NiN 的压缩效果主要来自“砍掉全连接层”，而 1×1 卷积本身的代价很小。

## 2.5 权重初始化

卷积层的权重用 Xavier 均匀初始化，偏置置零。这里有一个容易踩的坑：`net` 的直接子模块是四个 `nn.Sequential`（NiN 块）和若干池化层，**逐个遍历 `net` 是拿不到块内部的 `Conv2d` 的**。正确的写法是用 `apply` 递归到每一个子模块：

```python
def init_weights(m):
    """对卷积层做 Xavier 初始化，偏置置零"""
    if isinstance(m, nn.Conv2d):
        nn.init.xavier_uniform_(m.weight)
        nn.init.zeros_(m.bias)

net.apply(init_weights)
```

如果只写 `for layer in net:` 再判断 `isinstance(layer, nn.Conv2d)`，条件永远不成立，初始化会静默失效，网络实际使用的是 PyTorch 默认的 Kaiming 初始化。这不会报错，但会让“初始化方案”这一实验变量悄悄丢失，排查精度问题时很容易被忽略。

---

# 三、在 Fashion-MNIST 上训练

## 3.1 数据准备

Fashion-MNIST 有 10 类服饰图像，训练集 60000 张、测试集 10000 张，原图是 28×28 的单通道灰度图。NiN 的第一层卷积是按 224×224 输入设计的（11×11、步长 4），所以必须先把图片放大到 224×224，否则尺寸推不下去。

```python
trans = torchvision.transforms.Compose([
    torchvision.transforms.Resize((224, 224)),
    torchvision.transforms.ToTensor()
])

mnist_train = torchvision.datasets.FashionMNIST(
    root="data", train=True, transform=trans, download=True)
mnist_test = torchvision.datasets.FashionMNIST(
    root="data", train=False, transform=trans, download=True)

batch_size = 128
train_iter = torch.utils.data.DataLoader(
    mnist_train, batch_size, shuffle=True, num_workers=4)
test_iter = torch.utils.data.DataLoader(
    mnist_test, batch_size, shuffle=False, num_workers=4)
```

需要注意，把 28×28 放大到 224×224 只是插值放大，并不会带来新信息，反而让计算量涨了 64 倍——这是整个实验最大的时间开销来源。要追求效率，可以改成更小的输入并重新设计第一层，但那就不再是原版 NiN 的配置了。

## 3.2 评估与训练函数

评估函数在 `torch.no_grad()` 下跑完整个迭代器，累计预测正确的样本数：

```python
def evaluate_accuracy(data_iter, net, device=None):
    """在指定设备上计算模型准确率"""
    if isinstance(net, torch.nn.Module):
        net.eval()
        if device is None:
            device = next(iter(net.parameters())).device
        else:
            net.to(device)
    correct = torch.zeros((), dtype=torch.float32, device=device)
    total = 0
    with torch.no_grad():
        for x, y in data_iter:
            x, y = x.to(device), y.to(device)
            correct += (net(x).argmax(dim=1) == y).sum()
            total += y.shape[0]
    return correct.cpu().item() / total
```

训练函数用 SGD 优化交叉熵损失，每轮结束后在测试集上评估一次。进度条右侧实时显示轮内累计的平均损失和准确率：

```python
def train(net, train_iter, test_iter, num_epochs, lr, device):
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
            # l 是本批次的平均损失，乘以批内样本数后才能按样本加权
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

## 3.3 训练结果

学习率 0.05、不做动量、训练 10 轮，实测输出如下：

| 轮次 | 训练损失 | 训练准确率 | 测试准确率 |
| --- | --- | --- | --- |
| 1 | 2.2960 | 0.154 | 0.177 |
| 2 | 1.9862 | 0.278 | 0.447 |
| 3 | 1.2140 | 0.565 | 0.530 |
| 4 | 0.8310 | 0.694 | 0.629 |
| 5 | 0.8628 | 0.688 | 0.681 |
| 6 | 0.6024 | 0.778 | 0.785 |
| 7 | 0.5506 | 0.800 | 0.769 |
| 8 | 0.4937 | 0.820 | 0.837 |
| 9 | nan | 0.695 | 0.100 |
| 10 | nan | 0.100 | 0.100 |

前 8 轮是正常收敛的：损失从 2.30 降到 0.49，训练准确率从 0.154 升到 0.820，测试准确率在第 8 轮达到 0.837。对一个不到 200 万参数、没有批归一化的网络来说，这个成绩是合理的。

第 9 轮损失突然变成 `nan`，随后测试准确率掉到 0.100（也就是 10 分类时“全部猜同一类”的准确率）。从第 10 轮的训练准确率正好等于 0.100 可以确认：模型参数已经被 NaN 污染，输出退化成常数，`argmax` 恒为同一个类别。

## 3.4 为什么会发散

`nan` 不是随机出现的，通常有三个直接原因，结合这次实验的配置可以逐条排查：

1. **学习率偏大**：0.05 对 SGD 来说已经接近上限，而这个网络没有批归一化帮忙稳定激活值，也没有动量平滑更新方向。11×11 的大卷积核在第一步就会把梯度放大，一旦某一批出现较大的梯度，参数就会被推到极端值，下一轮前向直接溢出。
2. **激活值逐层放大**：两个 1×1 卷积在同一点上叠加了三次 ReLU 和非线性组合，没有 BN 做归一化，层间方差会累乘。可以打印每层输出的 `max` 与 `abs().mean()` 来观察是否在逐层膨胀。
3. **Xavier 初始化可能没生效**：如 2.5 节所述，如果初始化代码只遍历了 `net` 的直接子模块，实际用的是默认初始化，前几轮的尺度就不可控。

定位这类问题有几个常用手段：

- 打开异常检测：`with torch.autograd.set_detect_anomaly(True):` 让反向传播在出现 NaN 时直接报出具体算子。
- 每步打印梯度范数：`sum(p.grad.norm() for p in net.parameters())`，看是缓慢增长还是突然爆掉。
- 二分缩小学习率：从 0.05 依次试 0.02、0.01、0.005，找到不发散的最大值。

## 3.5 修改建议

最省事的修复是把学习率降到 0.01 左右，同时加上动量和梯度裁剪：

```python
optimizer = torch.optim.SGD(net.parameters(), lr=0.01, momentum=0.9)

# 训练循环内部，backward 之后、step 之前
torch.nn.utils.clip_grad_norm_(net.parameters(), max_norm=1.0)
optimizer.step()
```

更彻底的做法还有几种：

- **加批归一化**：在每个 NiN 块的卷积后插入 `nn.BatchNorm2d`，让每层输入保持稳定分布，是对付发散最有效的一招。
- **换成自适应优化器**：`torch.optim.Adam(net.parameters(), lr=1e-3)` 对学习率不敏感，前期收敛也更快。
- **加学习率调度**：用 `torch.optim.lr_scheduler.CosineAnnealingLR` 或 `ReduceLROnPlateau`，在损失停滞时自动降学习率。
- **延长训练并观察**：NiN 因为用 GAP 替代了全连接层，收敛本来就慢，10 轮偏短。如果训练稳定，跑到 30 轮以上通常还能再涨几个点。

另外要留意，表格里的“训练准确率”是**轮内所有批次的累计平均**，它天然滞后于轮末的真实水平。所以第 2 轮会出现“训练准确率 0.278 却测试准确率 0.447”的倒挂，这不是数据泄漏，而是统计口径不同造成的假象。

---

# 四、小结

NiN 用两个非常简洁的设计回答了“卷积网络能不能不要全连接层”这个问题：

- **NiN 块**把“卷积 + 全连接”的组合换成“卷积 + 两个 1×1 卷积”，在同一个感受野上堆出一个微型多层感知机，既增强了非线性，又把参数量与空间尺寸解耦。
- **全局平均池化**让最后一个块直接输出类别通道数，再对每个通道求全局均值，用零参数的方式完成分类，同时顺手获得了类激活图式的可解释性。

这两个部件后来分别演化成了 ResNet 的 bottleneck 和现代 CNN 的标配分类头，NiN 的历史地位正来源于此。

实践层面，这次实验给出了三条经验：一是**网络结构的形状推导要先用随机张量跑一遍**，比手算快也更可靠；二是**初始化代码必须递归到子模块**，否则会静默失效；三是**没有 BN 的网络用 0.05 的 SGD 学习率很容易在若干轮后发散**，出现 `nan` 时先降学习率、加梯度裁剪，再考虑加 BN 或换优化器。

---

## 参考资料

1. Lin M., Chen Q., Yan S. *Network In Network*. ICLR, 2014. arXiv:1312.4400.
2. 阿斯顿·张等.《动手学深度学习》（第二版）第 7 章：现代卷积神经网络。
