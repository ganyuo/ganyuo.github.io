---
title: 'PyTorch深度学习-GoogLeNet'
published: 2026-12-10 10:27:22
category: 学习笔记
tags: [学习笔记,深度学习,PyTorch,CNN,GoogLeNet]
series: "PyTorch深度学习"
description: 梳理 GoogLeNet 的设计背景与 Inception 块的核心思想，用 PyTorch 逐层搭建完整网络，并在 Fashion-MNIST 上训练 10 轮、分析结果。
author: ganyuo
pinned: false
draft: false
comment: true
---

> 环境：PyTorch 2.x + torchvision，CUDA 显卡，Python 3.11。输入分辨率统一放大到 $224 \times 224$，数据集为 Fashion-MNIST。

| 章节 | 主要内容 |
| --- | --- |
| 一 | GoogLeNet 的提出背景、Inception 块、1×1 卷积降维、整体架构 |
| 二 | 用 PyTorch 实现 Inception 块与完整网络，逐层形状推导与参数量核算 |
| 三 | 在 Fashion-MNIST 上训练 10 轮，记录并分析准确率变化 |
| 四 | 关键结论与踩坑总结 |

---

# 一、GoogLeNet 简介

## 1.1 从 AlexNet 到 GoogLeNet

2012 年 AlexNet 拿下 ImageNet 冠军之后，网络加深变宽成了最直觉的改进方向。VGG 就是这条路线上的代表：反复堆叠 $3 \times 3$ 卷积，一层层把通道数翻倍，结构极其规整。但这条路线的代价很直接——**参数集中在最后几个全连接层**，VGG-16 的参数量高达 1.38 亿，存储和计算都很吃紧，而且网络越深，梯度消失和过拟合越难控制。

GoogLeNet 走的是另一条路：不追求“更深更宽”的暴力堆叠，而是让网络在**同一层里同时用多种尺度的卷积核去看同一张特征图**，再自动决定该相信哪个尺度。这个模块叫 **Inception 块**（Inception block），名字取自电影《盗梦空间》（Inception）里“梦中梦”的嵌套结构，暗示模块内部再套模块。

它的成绩是 2014 年 ILSVRC 分类任务的冠军，top-5 错误率 6.67%，比当年 VGG 的 7.3% 更低，而参数量只有约 500 万，比 AlexNet 还少一个数量级。

## 1.2 Inception 块的核心思想

一张特征图上，不同位置的物体大小差别很大：远处的衬衫可能只占十几个像素，近处的鞋子可能铺满整张图。固定尺寸的卷积核只能匹配一种尺度，要覆盖多种尺度，传统做法是把不同尺寸卷积的结果当成不同“分支”分别训练，最后再融合。

Inception 块把这件事**放在同一层内并行完成**：输入同时送进四条分支，分别做 $1 \times 1$、$3 \times 3$、$5 \times 5$ 卷积和 $3 \times 3$ 最大池化，然后把四路输出在通道维度上拼接起来。

```mermaid
flowchart TD
    IN["输入特征图 (in_channels)"] --> B1["1×1 卷积 (c1 个通道)"]
    IN --> R2["1×1 卷积 (c2_reduce 个通道)"]
    IN --> R3["1×1 卷积 (c3_reduce 个通道)"]
    IN --> P["3×3 最大池化 stride=1 padding=1"]
    R2 --> B2["3×3 卷积 (c2 个通道)"]
    R3 --> B3["5×5 卷积 (c3 个通道)"]
    P --> B4["1×1 卷积 (c4 个通道)"]
    B1 --> CAT["按通道拼接"]
    B2 --> CAT
    B3 --> CAT
    B4 --> CAT
    CAT --> OUT["输出 (c1+c2+c3+c4 个通道)"]
```

要让四路结果能直接拼接，必须保证它们的**高宽完全一致**。于是三条卷积分支都使用 `padding` 让输出尺寸不变（$3 \times 3$ 用 padding=1，$5 \times 5$ 用 padding=2），池化分支则用 `stride=1, padding=1` 的 $3 \times 3$ 最大池化，效果上等价于“先做一次池化再取 1×1 卷积”，这样输出高宽和输入相同。

按这个设计，输出通道数就是四个分支通道数之和：

$$
C_{\text{out}} = c_1 + c_2 + c_3 + c_4
$$

## 1.3 1×1 卷积的降维作用

四条分支里的 $3 \times 3$ 和 $5 \times 5$ 卷积前面都额外插了一层 $1 \times 1$ 卷积，这是 Inception 块能省参数的关键。

$1 \times 1$ 卷积在空间上不混合任何相邻像素，它只在**通道方向**做一次线性组合，本质就是一个作用在每个像素上的全连接层。如果输入通道是 $C_{\text{in}}$、输出通道是 $C_{\text{mid}}$，参数量是 $C_{\text{in}} \cdot C_{\text{mid}}$；把 $C_{\text{mid}}$ 取得远小于 $C_{\text{in}}$，就等于先把通道数压下去。

举例：假设输入是 192 通道、$28 \times 28$ 的特征图，直接做 $5 \times 5$ 卷积到 32 通道，参数量为

$$
192 \times 32 \times 5 \times 5 = 153{,}600
$$

若先降到 16 通道再做 $5 \times 5$ 卷积，则

$$
192 \times 16 \times 1 \times 1 + 16 \times 32 \times 5 \times 5 = 3{,}072 + 12{,}800 = 15{,}872
$$

参数量降到原来的十分之一左右，计算量也同比减少。这就是论文中所说的**降维**（dimension reduction）：用 $1 \times 1$ 卷积先压通道、再抽特征，既保留了多尺度并行的表达能力，又把代价压回可接受范围。

## 1.4 GoogLeNet 的整体架构

完整网络由若干个“卷积 + Inception 堆叠 + 池化下采样”的阶段串联而成，原始论文里一共 22 层带参数的层（若把池化层也算进去则更深，因此又常被称为 GoogLeNet-22）。整体骨架可以概括为：

```mermaid
flowchart TD
    A["输入 3×224×224"] --> B["主干卷积 7×7/2 + 3×3 池化"]
    B --> C["卷积 1×1 → 3×3 + 3×3 池化"]
    C --> D["Inception(2 个) + 3×3 池化"]
    D --> E["Inception(5 个) + 3×3 池化"]
    E --> F["Inception(2 个)"]
    F --> G["全局平均池化"]
    G --> H["全连接分类层"]
```

各阶段的分工大致是：

- **主干阶段**：用 $7 \times 7$ 大卷积核快速把分辨率砍半，再用 $1 \times 1$ 和 $3 \times 3$ 卷积把通道数扩到 192，负责提低级纹理；
- **第三阶段**：两个 Inception 块在 $28 \times 28$ 分辨率上并行融合尺度，通道数从 192 涨到 480；
- **第四阶段**：五个 Inception 块堆在 $14 \times 14$ 分辨率上，是网络最“深”的部分，通道数涨到 832，负责高层语义；
- **第五阶段**：两个 Inception 块在 $7 \times 7$ 上收尾，通道数达到 1024。

## 1.5 设计上的其他巧思

### 1.5.1 用全局平均池化取代全连接层

AlexNet 和 VGG 的最后都是三层巨大的全连接层，参数量占了全网九成以上。GoogLeNet 直接把每张 $7 \times 7$ 的特征图按通道取平均，压成 1024 维向量，再只接一层到类别数的线性层。

这一步带来三个好处：参数骤减；对输入尺寸更宽容（不同分辨率都能压到同长度向量）；强迫每个通道学成“某个类别的响应强度”，可解释性更好。这也是后来几乎所有现代 CNN 的标配。

### 1.5.2 辅助分类器

原论文在中间层（第四阶段的两个 Inception 之后）额外接了两个**辅助分类器**（auxiliary classifier），把中间特征也送去做一次分类，损失按 0.3 的权重加进总损失。目的是给深层网络提供更短的梯度通路，缓解梯度消失。

辅助分类器只在训练时启用，推理时丢掉。实际复现时它对最终精度影响不大，很多简化实现（包括本文的实现）都会省略，用 Xavier 初始化配合 ReLU 已经能稳定训练。

### 1.5.3 与 VGG 的取舍对比

| 对比项 | VGG-16 | GoogLeNet |
| --- | --- | --- |
| 基本单元 | 同尺寸 $3 \times 3$ 卷积堆叠 | 多尺度并行的 Inception 块 |
| 参数量 | 约 1.38 亿（集中在全连接层） | 约 600 万（无大全连接层） |
| 感受野来源 | 靠层数堆叠 | 靠同层不同核尺寸 + 池化分支 |
| 设计哲学 | 规整、易扩展 | 精巧、重结构 |

VGG 胜在结构简单、迁移性好，GoogLeNet 胜在参数效率。后来的 Inception-v3/v4 把 $5 \times 5$ 卷积拆成两个 $3 \times 3$、再把 $n \times n$ 拆成 $1 \times n$ 和 $n \times 1$，都是沿着“用更少的参数换同样的表达力”这条线继续走。

---

# 二、用 PyTorch 实现 GoogLeNet

## 2.1 Inception 块的实现

Inception 块的四个分支在代码里就是四个 `nn.Sequential`，`forward` 里把它们拼起来即可。参数用七个整数描述：输入通道数，以及四个分支各自的输出通道数（其中两个卷积分支还需要额外的“中间压缩通道数”）。

```python
# 定义 Inception 块
class Inception(nn.Module):
    def __init__(self, in_channels, c1, c2_reduce, c2, c3_reduce, c3, c4):
        super().__init__()
        # 分支 1：单个 1×1 卷积
        self.branch1 = nn.Sequential(
            nn.Conv2d(in_channels, c1, kernel_size=1),
            nn.ReLU()
        )
        # 分支 2：1×1 降维后再做 3×3 卷积，padding=1 保证高宽不变
        self.branch2 = nn.Sequential(
            nn.Conv2d(in_channels, c2_reduce, kernel_size=1),
            nn.ReLU(),
            nn.Conv2d(c2_reduce, c2, kernel_size=3, padding=1),
            nn.ReLU()
        )
        # 分支 3：1×1 降维后再做 5×5 卷积，padding=2 保证高宽不变
        self.branch3 = nn.Sequential(
            nn.Conv2d(in_channels, c3_reduce, kernel_size=1),
            nn.ReLU(),
            nn.Conv2d(c3_reduce, c3, kernel_size=5, padding=2),
            nn.ReLU()
        )
        # 分支 4：3×3 最大池化后接 1×1 卷积，stride=1 保证高宽不变
        self.branch4 = nn.Sequential(
            nn.MaxPool2d(kernel_size=3, stride=1, padding=1),
            nn.Conv2d(in_channels, c4, kernel_size=1),
            nn.ReLU()
        )

    def forward(self, x):
        # 四路结果在通道维度拼接，dim=1 即通道维
        return torch.cat((self.branch1(x), self.branch2(x), self.branch3(x),
                          self.branch4(x)), dim=1)
```

几个容易写错的细节：

- 四路的 `padding` 必须配套（$1 \times 1$ 为 0、$3 \times 3$ 为 1、$5 \times 5$ 为 2），否则 `torch.cat` 会因为高宽不一致直接报错；
- 池化分支的 `stride` 必须是 1，用默认的 `stride=2` 会让这一路的高宽减半；
- 拼接用 `dim=1`，因为 PyTorch 张量布局是 `(N, C, H, W)`。

## 2.2 网络主体结构

把 Inception 块按 1.4 节划分的阶段串成一个 `nn.Sequential` 就行。这里的实现面向单通道灰度图输入（Fashion-MNIST 是 $1 \times 224 \times 224$），所以主干第一个卷积的输入通道写成 1；如果要做 ImageNet 三通道分类，把它改成 3 即可。

```python
# GoogLeNet 模型定义
net = nn.Sequential(
    # 第一阶段：大卷积核快速降分辨率
    nn.Conv2d(1, 64, kernel_size=7, stride=2, padding=3),
    nn.ReLU(),
    nn.MaxPool2d(kernel_size=3, stride=2, padding=1),
    # 第二阶段：1×1 压缩 + 3×3 扩张
    nn.Conv2d(64, 64, kernel_size=1),
    nn.ReLU(),
    nn.Conv2d(64, 192, kernel_size=3, padding=1),
    nn.ReLU(),
    nn.MaxPool2d(kernel_size=3, stride=2, padding=1),
    # 第三阶段：两个 Inception 块
    Inception(192, 64, 96, 128, 16, 32, 32),
    Inception(256, 128, 128, 192, 32, 96, 64),
    nn.MaxPool2d(kernel_size=3, stride=2, padding=1),
    # 第四阶段：五个 Inception 块
    Inception(480, 192, 96, 208, 16, 48, 64),
    Inception(512, 160, 112, 224, 24, 64, 64),
    Inception(512, 128, 128, 256, 24, 64, 64),
    Inception(512, 112, 144, 288, 32, 64, 64),
    Inception(528, 256, 160, 320, 32, 128, 128),
    nn.MaxPool2d(kernel_size=3, stride=2, padding=1),
    # 第五阶段与分类头
    Inception(832, 256, 160, 320, 32, 128, 128),
    Inception(832, 384, 192, 384, 48, 128, 128),
    nn.AdaptiveAvgPool2d((1, 1)),
    nn.Flatten(),
    nn.Linear(1024, 10)
)
```

注意每个 Inception 块的 `in_channels` 都等于上一个块的输出通道数之和，这是最容易抄错的地方。以第三阶段第一个块为例：输出是 $64 + 128 + 32 + 32 = 256$，所以紧接着的第二个块输入写 256；第二个块输出 $128 + 192 + 96 + 64 = 480$，于是第四阶段第一个块输入写 480。

`nn.AdaptiveAvgPool2d((1, 1))` 就是全局平均池化，它不关心输入高宽是多少，一律压成 $1 \times 1$，比手动写 `AvgPool2d(7)` 更稳妥。最后 `Flatten` 把 $1024 \times 1 \times 1$ 展平成 1024 维向量，接一层到 10 类的线性层。

## 2.3 逐层形状推导

喂一个 $1 \times 1 \times 224 \times 224$ 的假数据走一遍，可以验证每层输出形状是否符合预期：

```python
x = torch.rand(size=(1, 1, 224, 224))
for layer in net:
    x = layer(x)
    print(layer.__class__.__name__, 'output shape:\t', x.shape)
```

实际打印结果整理成表格如下（只保留关键信息）：

| 层 | 输出形状 (N, C, H, W) |
| --- | --- |
| Conv2d(7×7, s=2) | (1, 64, 112, 112) |
| MaxPool2d(3×3, s=2) | (1, 64, 56, 56) |
| Conv2d(1×1) | (1, 64, 56, 56) |
| Conv2d(3×3) | (1, 192, 56, 56) |
| MaxPool2d(3×3, s=2) | (1, 192, 28, 28) |
| Inception #1 | (1, 256, 28, 28) |
| Inception #2 | (1, 480, 28, 28) |
| MaxPool2d(3×3, s=2) | (1, 480, 14, 14) |
| Inception #3 | (1, 512, 14, 14) |
| Inception #4 | (1, 512, 14, 14) |
| Inception #5 | (1, 512, 14, 14) |
| Inception #6 | (1, 528, 14, 14) |
| Inception #7 | (1, 832, 14, 14) |
| MaxPool2d(3×3, s=2) | (1, 832, 7, 7) |
| Inception #8 | (1, 832, 7, 7) |
| Inception #9 | (1, 1024, 7, 7) |
| AdaptiveAvgPool2d | (1, 1024, 1, 1) |
| Flatten | (1, 1024) |
| Linear | (1, 10) |

形状变化符合预期：分辨率按 $224 \to 112 \to 56 \to 28 \to 14 \to 7$ 逐级减半，通道数按 $64 \to 192 \to 480 \to 512 \to 832 \to 1024$ 逐级上升，典型的“空间变小、通道变多”金字塔结构。

## 2.4 参数初始化

卷积核尺寸混杂（$1 \times 1$ 与 $5 \times 5$ 并存），用 Xavier 均匀初始化比较稳，它按输入输出通道数自动调整方差，避免深层信号逐层衰减：

```python
# 卷积层与全连接层用 Xavier 均匀初始化，偏置清零
for layer in net.modules():
    if isinstance(layer, nn.Conv2d) or isinstance(layer, nn.Linear):
        nn.init.xavier_uniform_(layer.weight)
        nn.init.zeros_(layer.bias)
```

遍历要用 `net.modules()` 而不是 `net`，因为网络是 `nn.Sequential`，`net` 的直接子元素是层和 Inception 块，块内部的卷积需要递归访问才能拿到。

## 2.5 参数规模核算

数一下整个网络的参数：

```python
total = sum(p.numel() for p in net.parameters())
print(total)  # 5977530
```

约 **598 万**参数，而 VGG-16 是 1.38 亿，差了二十多倍。参数之所以这么省，靠的就是三件事：所有 $3 \times 3$、$5 \times 5$ 卷积分支前都有 $1 \times 1$ 降维；大分辨率阶段（$28 \times 28$ 和 $14 \times 14$）的通道数被压在 512 以内；最后没有巨大的全连接层。

---

# 三、在 Fashion-MNIST 上训练

## 3.1 数据集与预处理

Fashion-MNIST 共 10 类服饰灰度图，训练集 60000 张、测试集 10000 张，原始尺寸 $28 \times 28$。因为我们的网络主干第一层是 $7 \times 7$、步长 2 的卷积，输入太小会一路把特征图压到 $1 \times 1$ 甚至报错，所以要先放大到 $224 \times 224$。

```python
# 需要 224×224 输入，因此在 ToTensor 之前先把图片放大
trans = torchvision.transforms.Compose([
    torchvision.transforms.Resize((224, 224)),
    torchvision.transforms.ToTensor()
])

mnist_train = torchvision.datasets.FashionMNIST(
    root="data", train=True, transform=trans, download=True)
mnist_test = torchvision.datasets.FashionMNIST(
    root="data", train=False, transform=trans, download=True)
```

顺序很关键：`Resize` 必须放在 `ToTensor` **前面**。`ToTensor` 之后的张量是 `(C, H, W)` 浮点格式，`Resize` 虽然也能处理，但插值行为和 PIL 图像略有差异，先缩放再转张量语义最清楚。

把 $28 \times 28$ 放大到 $224 \times 224$ 是双三次插值，并不会凭空多出细节，但对 GoogLeNet 这种为 ImageNet 设计的深层结构来说，保留足够的空间分辨率才能让后续三次下采样有东西可降。代价是单张图的计算量放大了 64 倍，训练会明显变慢。

## 3.2 数据迭代器

```python
# 初始化数据迭代器
batch_size = 125
train_iter = torch.utils.data.DataLoader(
    mnist_train, batch_size, shuffle=True, num_workers=4)
test_iter = torch.utils.data.DataLoader(
    mnist_test, batch_size, shuffle=False, num_workers=4)
```

训练集打乱、测试集不打乱是固定套路。`num_workers=4` 让 CPU 并行做图片解码和缩放，否则 GPU 会一直等数据。批次取 125 是为了让 60000 张图刚好整除成 480 个批次，省掉最后那个不满批次的边界处理。

## 3.3 评估与训练函数

评估函数只做前向、不算梯度，统计预测正确的样本数占比：

```python
# 计算在指定设备上模型的准确率
def evaluate_accuracy(data_iter, net, device=None):
    net.eval()  # 切到评估模式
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
    return correct.cpu().item() / total
```

注意 `correct` 用张量而不是 Python 整数来累加，这样每次累加都发生在 GPU 上，避免每个批次都把数据拷回 CPU 造成同步开销。

训练函数按批次做标准的“清零梯度 → 前向 → 算损失 → 反向传播 → 更新参数”五步：

```python
# 训练模型
def train(net, train_iter, test_iter, num_epochs, lr, device=None):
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
            # l 是本批次平均损失，乘批内样本数后才能按样本数加权求平均
            train_loss += l * y.shape[0]
            train_acc += (y_hat.argmax(dim=1) == y).sum()
            train_total += y.shape[0]
            # 进度条右侧实时显示当前累计的 loss 和 acc
            pbar.set_postfix(loss=f'{train_loss.cpu().item() / train_total:.4f}',
                             acc=f'{train_acc.cpu().item() / train_total:.3f}')
        pbar.close()
        test_acc = evaluate_accuracy(test_iter, net)
        print(f'epoch {epoch + 1}, '
              f'loss {train_loss.cpu().item() / train_total:.4f}, '
              f'train acc {train_acc.cpu().item() / train_total:.3f}, '
              f'test acc {test_acc:.3f}')
```

这里有个容易忽略的点：`loss(y_hat, y)` 默认 `reduction='mean'`，返回的是**当前批次的平均损失**。如果直接累加这些平均值再除以批次数，就会变成“按批次等权平均”，最后那个批次样本少，权重就被高估了。正确做法是乘上 `y.shape[0]` 还原成批次总损失，最后除以总样本数，得到严格的按样本加权平均。

## 3.4 训练配置

```python
lr = 0.05
num_epochs = 10
device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
train(net, train_iter, test_iter, num_epochs, lr, device)
```

10 轮、SGD、学习率 0.05，没有加 momentum 也没有学习率衰减，是最朴素的配置。选 0.05 而不是 0.1，是因为没加 momentum 时大学习率容易在后期震荡。

## 3.5 训练结果

整个训练流程可以概括为：

```mermaid
flowchart TD
    A["读取 Fashion-MNIST 并 Resize 到 224×224"] --> B["Xavier 初始化卷积层与线性层"]
    B --> C["送入 GPU，SGD lr=0.05"]
    C --> D["每个 batch：前向 → 算损失 → 反向 → 更新"]
    D -->|"一个 epoch 结束"| E["测试集上 eval() 算准确率"]
    E -->|"不足 10 轮"| C
    E -->|"满 10 轮"| F["记录最终精度"]
```

10 轮的实际输出：

| epoch | loss | train acc | test acc |
| --- | --- | --- | --- |
| 1 | 2.0545 | 0.256 | 0.502 |
| 2 | 0.9014 | 0.647 | 0.732 |
| 3 | 0.5913 | 0.779 | 0.807 |
| 4 | 0.4544 | 0.830 | 0.836 |
| 5 | 0.3933 | 0.854 | 0.798 |
| 6 | 0.3536 | 0.868 | 0.839 |
| 7 | 0.3232 | 0.879 | 0.874 |
| 8 | 0.3017 | 0.886 | 0.881 |
| 9 | 0.2855 | 0.893 | 0.883 |
| 10 | 0.2701 | 0.899 | 0.881 |

最终测试集准确率 **88.1%**，训练集准确率 89.9%，两者只差不到 2 个百分点，说明容量和正则化配比还算合理，没有明显过拟合。

## 3.6 结果分析

### 3.6.1 为什么第一轮 test acc 反而高于 train acc

第 1 轮训练准确率只有 25.6%，测试准确率却有 50.2%，看起来违背常理。原因是两者的**统计口径不同**：train acc 是整个 epoch 内所有批次的累计平均，包含模型还是随机参数时最开始的几百个批次，把平均值拉得很低；而 test acc 是在 epoch 全部训练完成之后才测的，反映的是“学完一轮后的水平”。到第 2 轮以后，训练准确率的统计区间里绝大多数的批次都已经是较优参数，这个问题就自然消失了。

### 3.6.2 第 5 轮的测试准确率回落

第 5 轮 loss 继续下降到 0.3933、训练准确率升到 0.854，测试准确率却从 0.836 掉到 0.798，随后第 6 轮又回到 0.839。这种单轮抖动在纯 SGD（无 momentum）配 0.05 学习率时很常见：学习率偏大时，参数在损失曲面的陡峭方向上会来回跳，恰好测到“跳偏”的那个点就会看到精度回落。加 momentum 或改用 Adam、或者在后期做学习率衰减（如每 3 轮乘 0.5）都能明显平滑这条曲线。

### 3.6.3 收敛速度与精度的权衡

前 4 轮准确率爬升很快（0.502 → 0.836），后 6 轮从 0.839 到 0.881，只涨了 4 个百分点，说明模型已经接近这套配置下的能力上限。提升空间主要在：

1. **数据增强**：`RandomCrop`、`RandomHorizontalFlip`、`ColorJitter`，对服饰分类尤其有效；
2. **学习率调度**：`CosineAnnealingLR` 或阶梯衰减，通常能再涨 1~2 个点；
3. **优化器**：SGD + momentum 0.9 是同类任务上更稳的默认选择；
4. **分辨率策略**：$28 \times 28$ 直接放大到 224 会带来大量插值冗余计算，实际工程中常直接改网络首层步长、或用 $96 \times 96$ 左右的小分辨率训练，速度能快好几倍而精度损失很小。

---

# 四、总结

把这篇笔记的要点压缩成几条：

- GoogLeNet 的核心创新是 **Inception 块**：同一层内并行使用 $1 \times 1$、$3 \times 3$、$5 \times 5$ 卷积和池化，把多尺度特征融合成一次拼接，让网络自己决定信任哪个尺度。
- 让这种“多分支并行”变得可行的关键是 **1×1 卷积降维**：先压通道再抽特征，把 $5 \times 5$ 卷积的参数量压掉一个数量级。
- **全局平均池化**取代大全连接层，把参数量从亿级压到约 600 万，同时增强了对输入尺寸的适应性。
- 实现时最容易错的三处：四路分支的 `padding` 要配套保证高宽一致、池化分支 `stride` 必须为 1、每个 Inception 块的 `in_channels` 必须等于上一块四路通道数之和。
- 在 Fashion-MNIST 上把 $28 \times 28$ 放大到 $224 \times 224$ 后训练 10 轮，最终测试准确率 88.1%，训练/测试精度接近，没有明显过拟合；曲线在中期出现小幅抖动，主要是固定大学习率 + 无 momentum 导致的。
- 对比 VGG 的“规整堆叠”，GoogLeNet 证明了**结构设计比单纯堆层数更能提升参数效率**，这一思路一路延续到 Inception-v3/v4 以及后来的轻量化网络设计里。
