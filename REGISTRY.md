# 静态 npm registry（iOS 用）

这个分支只做一件事：让 dsh-go 在 iOS 上能装到 `dsh-go-purge`。
iOS 的插件管理器只接受 registry 包，不接受 git 地址或本地文件，
而 npm 上的版本停在 0.4.18，所以这里放一份最小 registry 元数据。

## 怎么用

在 iOS 的 dsh-go 里让模型执行：

```
plugin_manager install_bundle target="dsh-go-purge@0.7.8" registry="https://nana7mi0.github.io/dsh-purge-go/"
```

## 这是什么

- `dsh-go-purge`：账号名对应的元数据（无扩展名，符合 npm registry 协议）
- `.nojekyll`：让 GitHub Pages 不做 Jekyll 处理，保留无扩展名文件
- tarball 指向 GitHub Release 上的附件，不在这里另存一份

## 注意

iOS 上只有注入层和工具可用，补丁层不适用（引擎随 App 打包，没有源码补丁的落点）。
