---
title: 'PyTorch深度学习-VGG'
published: 2026-12-08 09:58:02
category: 学习笔记
tags: [学习笔记,深度学习,PyTorch,VGG]
series: "PyTorch深度学习"
description: 梳理 VGG 用 3×3 小卷积核堆叠网络的思路，用 PyTorch 实现 VGG 块并组装 VGG-11，逐层核对尺寸与参数量，最后给出 Fashion-MNIST 的训练演示流程。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 环境：PyTorch + torchvision，Fashion-MNIST 数据集。
> 本篇重点在结构本身：先讲 VGG 的设计思路，再用 PyTorch 搭出 VGG-11 并核算尺寸与参数，最后给出训练演示的代码流程。

| 章节 | 内容 |
| --- | --- |
| 一、VGG 介绍 | 小卷积核堆叠、VGG 块、各版本配置 |
| 二、PyTorch 实现 | VGG 块、按配置组装、参数量核算、初始化 |
| 三、训练演示 | 数据预处理、训练流程、未运行的说明 |

---

# 一、VGG 介绍

## 1.1 从 AlexNet 到 VGG

VGG 来自牛津大学的 Visual Geometry Group，在 2014 年的 ILSVRC 上拿到分类任务第二名（top-5 错误率 7.3%，集成版本 6.8%），冠军是 GoogLeNet。它没有像后来的网络那样引入分支、残差或注意力，而是把一件很朴素的事情做到了极致：**全部用 3×3 小卷积核，把网络堆到 16～19 层**。

相比 AlexNet 的 11×11、5×5 大卷积核，VGG 的结构显得非常规整：卷积只用 3×3、步长 1、padding 1（尺寸不变），池化只用 2×2、步长 2（尺寸减半），通道数依次是 64、128、256、512、512。整张网络就是这几个积木反复拼接，读起来几乎没有意外。

## 1.2 为什么用小卷积核堆叠

### 1.2.1 感受野不变，参数更少

两个 3×3 卷积串联，感受野等价于一个 5×5；三个 3×3 串联，等价于 7×7。但参数量差很多（假设输入输出通道都是 C）：

| 组合 | 感受野 | 参数量 |
| --- | --- | --- |
| 1 个 5×5 | 5×5 | $25C^2$ |
| 2 个 3×3 | 5×5 | $18C^2$ |
| 1 个 7×7 | 7×7 | $49C^2$ |
| 3 个 3×3 | 7×7 | $27C^2$ |

把 7×7 换成三层 3×3，参数量只有原来的约 55%，感受野却完全一样。这是 VGG 最核心的动机。

### 1.2.2 非线性更强

每层卷积后面都跟一次 ReLU，三层 3×3 就有三次非线性变换，而一个 7×7 只有一次。决策函数变得更“曲折”，表达能力更强，也更难被线性近似。

### 1.2.3 感受野的递推

单层 3×3 的感受野是 3，再叠一层变成 $3 + (3-1) = 5$，第三层是 $5 + 2 = 7$。一般地，$n$ 个 3×3 卷积的感受野为 $2n + 1$。这个式子说明：想扩大感受野，叠层比放大核更划算。

## 1.3 VGG 块与整体结构

VGG 把“若干个 3×3 卷积 + 一次 2×2 最大池化”封装成一个**VGG 块**（VGG block）。块内卷积保持高宽不变，只增加通道；块末的池化把高宽减半。整个网络由 5 个这样的块串起来：

```mermaid
flowchart TD
    A["输入 1×224×224"] --> B["VGG 块1：3×3 卷积 ×1，64 通道"]
    B --> C["2×2 最大池化 → 112×112"]
    C --> D["VGG 块2：3×3 卷积 ×1，128 通道"]
    D --> E["2×2 最大池化 → 56×56"]
    E --> F["VGG 块3：3×3 卷积 ×2，256 通道"]
    F --> G["2×2 最大池化 → 28×28"]
    G --> H["VGG 块4：3×3 卷积 ×2，512 通道"]
    H --> I["2×2 最大池化 → 14×14"]
    I --> J["VGG 块5：3×3 卷积 ×2，512 通道"]
    J --> K["2×2 最大池化 → 7×7"]
    K --> L["Flatten → 25088"]
    L --> M["FC 4096 + ReLU + Dropout"]
    M --> N["FC 4096 + ReLU + Dropout"]
    N --> O["FC 10"]
```

各块里卷积层数不同，就得到不同深度的版本，常见的有四种：

| 网络 | 各块卷积数 | 卷积层总数 | 参数量（1000 类） |
| --- | --- | --- | --- |
| VGG-11 | 1, 1, 2, 2, 2 | 8 | 约 1.33 亿 |
| VGG-13 | 2, 2, 2, 2, 2 | 10 | 约 1.33 亿 |
| VGG-16 | 2, 2, 3, 3, 3 | 13 | 约 1.38 亿 |
| VGG-19 | 2, 2, 4, 4, 4 | 16 | 约 1.44 亿 |

下面实现最浅的 VGG-11：8 个卷积层 + 3 个全连接层。

## 1.4 参数量为什么这么大

VGG-11 在 224×224 输入、10 类输出下大约有 **1.29 亿**参数，其中第一个全连接层（25088 → 4096）一个就占了 1.03 亿，接近总量的 80%。卷积层加起来不到一千万，只占 7% 左右。

这和 AlexNet 的结论一样：**参数集中在全连接层，计算集中在卷积层**。VGG 把这个特点放大了——它的卷积部分计算量比 AlexNet 大得多，因为每层都在较高分辨率上堆了大量 3×3 卷积；但真正撑爆显存的是那个 4096 维的全连接头。后来的网络用全局平均池化替换全连接层，很大程度上就是冲着这个问题去的。

---

# 二、用 PyTorch 实现 VGG

## 2.1 定义 VGG 块

一个 VGG 块 = `num_convs` 个 3×3 卷积（padding 1 保持尺寸）+ ReLU，最后接 2×2 池化：

```python
from torch import nn

def vgg_block(num_convs, in_channels, out_channels):
    layers = []
    for _ in range(num_convs):
        # 3×3 卷积 + padding 1：高宽不变，只改通道数
        layers.append(nn.Conv2d(in_channels, out_channels, kernel_size=3, padding=1))
        layers.append(nn.ReLU())
        in_channels = out_channels
    # 每个块末尾统一把高宽减半
    layers.append(nn.MaxPool2d(kernel_size=2, stride=2))
    return nn.Sequential(*layers)
```

用 `nn.Sequential(*layers)` 把列表展开成顺序容器，块内部的层数就可以随 `num_convs` 变化，不用手写每一层。

## 2.2 按配置组装网络

把每个块的“卷积层数、输出通道数”写成一个元组序列，逐块拼接即可。全连接部分的输入维度要跟着最后一个块的通道数走：224 的输入经过 5 次池化变成 7×7，所以是 `out_channels × 7 × 7`。

```python
# 每个元素为（卷积层个数, 输出通道数）：1,1,2,2,2 即 VGG-11
conv_arch = ((1, 64), (1, 128), (2, 256), (2, 512), (2, 512))

def vgg(conv_arch):
    conv_blks = []
    in_channels = 1          # Fashion-MNIST 是单通道灰度图
    for num_convs, out_channels in conv_arch:
        conv_blks.append(vgg_block(num_convs, in_channels, out_channels))
        in_channels = out_channels
    # 224 → 112 → 56 → 28 → 14 → 7，展平后为 512×7×7
    return nn.Sequential(
        *conv_blks,
        nn.Flatten(),
        nn.Linear(out_channels * 7 * 7, 4096), nn.ReLU(), nn.Dropout(0.5),
        nn.Linear(4096, 4096), nn.ReLU(), nn.Dropout(0.5),
        nn.Linear(4096, 10)
    )

net = vgg(conv_arch)
```

这里 `out_channels` 取的是循环结束后最后一个块的值（512），所以全连接层不用另外传参。这种写法简洁，但依赖 `conv_arch` 非空，换配置时稍微留神。

## 2.3 逐层尺寸与参数量

按 224×224 输入把每层算一遍，结果如下（参数量 = 权重 + 偏置）：

| 结构 | 输出尺寸 | 参数量 |
| --- | --- | --- |
| 输入 | 1×224×224 | 0 |
| 块1：Conv 3×3（1→64） | 64×224×224 | 640 |
| 块1：Conv 3×3（64→64） | 64×224×224 | 36,928 |
| MaxPool 2×2 | 64×112×112 | 0 |
| 块2：Conv 3×3（64→128） | 128×112×112 | 73,856 |
| 块2：Conv 3×3（128→128） | 128×112×112 | 147,584 |
| MaxPool 2×2 | 128×56×56 | 0 |
| 块3：Conv 3×3（128→256） | 256×56×56 | 295,168 |
| 块3：Conv 3×3（256→256） | 256×56×56 | 590,080 |
| MaxPool 2×2 | 256×28×28 | 0 |
| 块4：Conv 3×3（256→512） | 512×28×28 | 1,180,160 |
| 块4：Conv 3×3（512→512） | 512×28×28 | 2,359,808 |
| MaxPool 2×2 | 512×14×14 | 0 |
| 块5：Conv 3×3（512→512） | 512×14×14 | 2,359,808 |
| 块5：Conv 3×3（512→512） | 512×14×14 | 2,359,808 |
| MaxPool 2×2 | 512×7×7 | 0 |
| Flatten | 25,088 | 0 |
| FC1 25088 → 4096 | 4096 | 102,764,544 |
| FC2 4096 → 4096 | 4096 | 16,781,312 |
| FC3 4096 → 10 | 10 | 40,970 |
| 合计 | — | 128,990,666 |

几个值得记住的数字：

- `Flatten` 之后的 **25,088 = 512 × 7 × 7**，它决定了第一个全连接层的输入维度，改输入尺寸时这个数必须重算；
- 单个 FC1 就有 1.03 亿参数，是 AlexNet 全部参数的两倍多；
- 卷积层总参数约 940 万，只占 7.3%，但计算量几乎全在卷积部分。

搭完网络后，可以用一个随机张量把形状打印出来核对：

```python
import torch

x = torch.rand(size=(1, 1, 224, 224))
for layer in net:
    x = layer(x)
    print(layer.__class__.__name__, 'output shape:\t', x.shape)
```

顶层只有 5 个 VGG 块和 Flatten、Linear、ReLU、Dropout 这些分类层，所以打印出来是 `Sequential`、`Sequential`……`Flatten`、`Linear` 这样粗粒度的结果；想看块内部的卷积层，需要再往里遍历一层。

## 2.4 参数初始化

初始化要注意一个坑：VGG 的卷积层被包在 `nn.Sequential` 块里，直接 `for layer in net` 只会拿到 5 个块和全连接层，块里的 `Conv2d` 是碰不到的。想遍历所有层，得用 `net.modules()` 递归展开：

```python
# net.modules() 会递归遍历所有子模块，块里的卷积层也能取到
for m in net.modules():
    if isinstance(m, nn.Conv2d) or isinstance(m, nn.Linear):
        nn.init.xavier_uniform_(m.weight)
        nn.init.zeros_(m.bias)
```

Xavier 初始化让每层输出的方差保持一致，配合 ReLU 在这个深度的网络上能稳定收敛；偏置统一清零。

---

# 三、在 Fashion-MNIST 上训练

## 3.1 数据与训练设置

思路很简单：把 28×28 的图放大到 224×224，直接复用原版的输入尺寸，网络结构一行不用改。

```python
import torchvision

trans = torchvision.transforms.Compose([
    torchvision.transforms.Resize((224, 224)),   # 必须在 ToTensor 之前
    torchvision.transforms.ToTensor()
])
train_set = torchvision.datasets.FashionMNIST(
    root="data", train=True, transform=trans, download=True)
test_set = torchvision.datasets.FashionMNIST(
    root="data", train=False, transform=trans, download=True)

# VGG 的显存和算力开销都比 AlexNet 大，batch 取 64
batch_size = 64
train_iter = torch.utils.data.DataLoader(train_set, batch_size, shuffle=True, num_workers=4)
test_iter = torch.utils.data.DataLoader(test_set, batch_size, shuffle=False, num_workers=4)
```

训练循环就是标准的五步：清零梯度、前向、算交叉熵、反传、更新。这里用 SGD、学习率 0.05、跑 10 轮，每轮结束在测试集上评估一次：

```python
import torch

device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
net.to(device)
optimizer = torch.optim.SGD(net.parameters(), lr=0.05)
criterion = nn.CrossEntropyLoss()

for epoch in range(10):
    net.train()                       # 打开 dropout
    for x, y in train_iter:
        x, y = x.to(device), y.to(device)
        optimizer.zero_grad()
        l = criterion(net(x), y)
        l.backward()
        optimizer.step()
    # 评估模式：关闭 dropout，并用 no_grad 省掉反传开销
    net.eval()
    correct = total = 0
    with torch.no_grad():
        for x, y in test_iter:
            x, y = x.to(device), y.to(device)
            correct += (net(x).argmax(dim=1) == y).sum().item()
            total += y.shape[0]
    print(f'epoch {epoch + 1}, test acc {correct / total:.3f}')
```

## 3.2 关于运行结果

VGG-11 要在这份 224×224 的 Fashion-MNIST 上跑满 10 轮，耗时明显超过 AlexNet——8 个卷积层都在较高分辨率上做 3×3 卷积，外加一个上亿参数的全连接头，本地机器跑一轮就要很久，所以这里**没有实际运行训练，也就没有准确率数字**。这篇只把它当作结构演示：尺寸和参数量都可以用 2.3 节的表格核对，训练流程则和 AlexNet 完全一致。

---

# 四、小结

- VGG 的核心不是新奇的模块，而是把 3×3 卷积堆叠用到底：感受野等价于大核，参数却少得多，还多了几层非线性。
- VGG 块 = 若干次 3×3 卷积（padding 1）+ 一次 2×2 池化，5 个块把 224 一路压到 7×7。
- 组装网络的诀窍是把“每块几层卷积、多少通道”写成配置，块函数和网络函数各管一件事。
- 全连接层吃掉了 92% 以上的参数（单是 FC1 就 1.03 亿），这就是 VGG 显存占用高、推理慢的主要原因。
- 换输入尺寸或换数据集时，先算 `Flatten` 后的维度，再改 `nn.Linear` 的输入参数，否则一定报形状不匹配。
