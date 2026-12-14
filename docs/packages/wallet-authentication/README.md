# 钱包认证

| 需求 | 选择 |
| --- | --- |
| 定义账户、挑战和证明，校验挑战时间及受众 | [wallet-auth](wallet-auth.md) |
| 创建 SIWE 消息，验证普通签名或显式使用 ERC-1271 | [wallet-auth-evm](wallet-auth-evm.md) |
| 浏览器发现钱包、连接并请求签名 | [wallet-auth-metamask](wallet-auth-metamask.md) |

应用签发并保存挑战，协议适配器根据原挑战生成消息，浏览器连接器负责取得证明。服务端用原挑战验签并负责一次性消费。跨设备关联、会话和账号绑定由应用管理。核验转账请看[支付凭证核验](../payment-verification/README.md)。
