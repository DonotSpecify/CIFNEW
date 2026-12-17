# API 接口文档

> 本文档描述**当前仓库实际实现**的后端接口

## 0. 服务、端口与配置

| 服务 | 启动命令 | 配置文件 | 默认端口 | 角色 |
|------|----------|----------|----------|------|
| `orbit-server`（Go 后端） | `cd orbit-server && ./orbit-server` | `orbit-server/orbit-config.json` | `3456` | OrbitDB 文档库 HTTP API；只实现 `handlers.go` 中注册的路由 |
| Kubo（IPFS 守护进程） | `npm run ipfs`（`ipfs daemon --enable-pubsub-experiment`） | `~/.ipfs/config` | `5001`（HTTP RPC）、`4001`（swarm） | 前端浏览器通过 `kubo-rpc-client` 直连 `/api/v0` |



前端环境变量（`.env`）：

| 变量 | 默认值 | 读取位置 |
|------|--------|----------|
| `REACT_APP_HELIA_URL` | `http://localhost:3456` | `src/services/backendClient.js:8` |
| `REACT_APP_IPFS_URL` | `http://localhost:5001/api/v0` | `src/config.js` |
| `REACT_APP_IPFS_HOST` / `_PORT` / `_PROTOCOL` | `localhost` / `5001` / `http` | `src/config.js`（`REACT_APP_IPFS_URL` 未设置时用于拼接） |
| `REACT_APP_GUN_PEERS` | `http://localhost:8765/gun`（逗号分隔多个） | `src/config.js` |

## 1. 通用约定

- **数据格式**：OrbitDB API 的请求与响应均为 `application/json`。
- **认证**：当前 Go 后端未实现 API Key / Token 校验，也未实现速率限制。
- **CORS**：
  - Go 后端对所有响应设置 `Access-Control-Allow-Origin: *`、
    `Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS`、
    `Access-Control-Allow-Headers: Content-Type, Authorization`，`OPTIONS` 预检直接返回 `200`。
- **成功响应**：没有统一的 `{success, data}` 外层包装，**直接返回业务数据**（对象 / 数组 / `null`）。
- **错误响应**：统一为 `{"error": "错误描述"}`，由 HTTP 状态码表达错误类型。


### 1.1 Go 后端状态码

| 状态码 | 含义 | 典型响应 |
|--------|------|----------|
| `200` | 成功（查询不到文档时也是 `200` + `null`） | 数据或 `{"ok": true}` |
| `400` | 请求格式错误 / 缺少必填字段 | `{"error": "invalid JSON body"}` |
| `404` | 未知的数据库名或不支持的动作 | `{"error": "unknown database: xxx"}` |
| `405` | 方法不允许（legacy `/api/db/put` 路由） | `{"error": "POST required"}` |
| `500` | OrbitDB / IPFS 内部错误 | `{"error": "unable to put document: ..."}` |

---

## 2. OrbitDB 后端 API（Go `orbit-server`，`:3456`）

### 2.1 路由总表（`handlers.go:RegisterRoutes`）

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/ping` | 健康检查 |
| `GET` | `/api/p2p/status` | 节点连接状态（PeerID、已连接数） |
| `GET` | `/api/p2p/peers` | 已连接的对等节点列表 |
| `GET` | `/api/dbs` | 服务器已打开的数据库名列表 |
| `POST` | `/api/db/{name}/put` | 写入（upsert）文档到数据库 `{name}` |
| `GET` | `/api/db/{name}/get/{id}` | 按 `_id` 读取文档 |
| `GET` | `/api/db/{name}/all` | 读取数据库 `{name}` 的全部文档 |

> ⚠️ **legacy 路由注意**：当前 `orbit-config.json` 配置了 **18 个数据库**（见 §3.4），
> `len(mc.Names()) != 1`，因此 `/api/db/put`、`/api/db/get/{id}`、`/api/db/all` **不会被注册**：
> - `POST /api/db/put` → `400 {"error":"missing db name and action"}`
> - `GET /api/db/get/xxx` → `404 {"error":"unknown database: get"}`
>
> 因此当前多数据库配置下应使用 `dbNamedPut/dbNamedGet/dbNamedAll`（见 §3.1）。

`{name}` 必须是 `orbit-config.json` 中 `dbs[].name`（区分大小写），否则返回
`404 {"error": "unknown database: {name}"}`。

### 2.2 健康检查

```
GET /api/ping
```

```bash
curl http://localhost:3456/api/ping
```

```json
{ "ok": true, "timestamp": 1776312345678 }
```

`timestamp` 为 Unix 毫秒时间戳；该处理器不做 HTTP 方法校验。

### 2.3 P2P 节点状态

```
GET /api/p2p/status
```

```bash
curl http://localhost:3456/api/p2p/status
```

```json
{ "connected": true, "peerId": "12D3KooW...", "peers": 3 }
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `connected` | `boolean` | 是否从 Kubo 取到自身 PeerID |
| `peerId` | `string` | 本地 Kubo 节点 PeerID（取不到时为 `""`） |
| `peers` | `number` | 当前已连接的对等节点数量 |

> 实现上使用服务器内第一个数据库客户端共享的 Kubo CoreAPI。

### 2.4 对等节点列表

```
GET /api/p2p/peers
```

```bash
curl http://localhost:3456/api/p2p/peers
```

```json
{
  "peers": [
    { "peer": "12D3KooW...", "addr": "/ip4/1.2.3.4/tcp/4001", "latency": "12.3ms" }
  ]
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `peers[].peer` | `string` | 对端 PeerID |
| `peers[].addr` | `string` | 对端 multiaddr |
| `peers[].latency` | `string` | 延迟（Go `time.Duration.String()`），取不到时为 `""` |

无连接时为 `{"peers": []}`。

### 2.5 数据库列表

```
GET /api/dbs
```

```bash
curl http://localhost:3456/api/dbs
```

```json
["users", "companies", "companyRelated", "orbitdt", "2026-07", "CommonQA", "images"]
```

> 直接序列化 Go `map` 的键，**顺序不固定**；包含 `users`、`companies` 等非月份库。
> 前端 `backendClient.fetchMonthDBs()` 会按 `/^\d{4}-(0[1-9]|1[0-2])$/` 过滤出月份库并排序。

### 2.6 写入文档（upsert）

```
POST /api/db/{name}/put
```

请求体就是**文档对象本身**（不是 `{doc: ...}` 包装）。DocumentStore 以 `_id` 为主键，同 `_id` 重复写入即覆盖。

```bash
curl -X POST http://localhost:3456/api/db/companies/put \
  -H "Content-Type: application/json" \
  -d '{"_id":"10086","name":"某某公司","updatedAt":1776312345678}'
```

Response `200`：

```json
{ "ok": true, "id": "10086" }
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `ok` | `boolean` | 固定 `true` |
| `id` | `string` | 取自请求文档的 `_id`（缺失或非字符串时为 `""`，**不会自动生成**） |

错误：

| 状态码 | 响应 | 触发条件 |
|--------|------|----------|
| `400` | `{"error":"invalid JSON body"}` | 请求体不是合法 JSON |
| `400` | `{"error":"invalid document"}` | 请求体为 `null` |
| `404` | `{"error":"unknown database: {name}"}` | 数据库名未在配置中 |
| `404` | `{"error":"unsupported action: put"}` | 方法不是 `POST`（注意：是 `404` 而不是 `405`） |
| `500` | `{"error":"unable to put document: ..."}` | OrbitDB 写入失败 |

> 方法判断在 `handleDBNamed` 内，非 POST 的 `put` 会落到 `default` 分支返回 `404 unsupported action`；
> 只有直接命中 legacy 路由（单库模式）时才会得到 `405 {"error":"POST required"}`。

### 2.7 读取单篇文档

```
GET /api/db/{name}/get/{id}
```

```bash
curl http://localhost:3456/api/db/companies/get/10086
```

Response `200`（找到）：

```json
{ "_id": "10086", "name": "某某公司", "updatedAt": 1776312345678 }
```

Response `200`（未找到）：

```json
null
```

> 未找到返回 **`200` + `null`**，不是 `404`。`id` 为空（`/api/db/{name}/get/`）时返回
> `400 {"error":"id required"}`。`id` 需 URL 编码（`backendClient` 使用 `encodeURIComponent`）。
> 该动作不做 HTTP 方法校验。

### 2.8 读取全部文档

```
GET /api/db/{name}/all
```

```bash
curl http://localhost:3456/api/db/companies/all
```

Response `200`：

```json
[
  { "_id": "10086", "name": "某某公司" },
  { "_id": "10087", "name": "另一家公司" }
]
```

无数据时返回 `[]`；方法不是 `GET` 时返回 `404 {"error":"unsupported action: all"}`。

> 部分 OrbitDB 实现/版本会在数组元素外包一层 `{hash, key, value}`，`backendClient.dbCompaniesAll()`
> 已做 `doc.value ? doc.value : doc` 解包；直接调用 HTTP 时需自行判断。
> 全部文档一次性返回、**无分页参数**——按月分库（`2026-07`…`2027-06`）就是为了控制单库体积。

### 2.9 Go 后端错误响应汇总

| 状态码 | 响应体 | 出现位置 |
|--------|--------|----------|
| `400` | `{"error":"missing db name and action"}` | 路径形如 `/api/db/{name}`（没有动作段） |
| `400` | `{"error":"invalid JSON body"}` | `put` 请求体解析失败 |
| `400` | `{"error":"invalid document"}` | `put` 请求体为 `null` |
| `400` | `{"error":"id required"}` | `get` 的 `id` 为空 |
| `404` | `{"error":"unknown database: {name}"}` | `{name}` 不在配置中 |
| `404` | `{"error":"unsupported action: {action}"}` | 动作不是 `put` / `get/...` / `all`，或方法不对 |
| `405` | `{"error":"POST required"}` | legacy `/api/db/put` 非 POST |
| `500` | `{"error":"unable to ..."}` | OrbitDB 读写异常（如 `unable to put document: ...`） |

---

## 3. 前端调用映射与数据模型

### 3.1 `backendClient` 方法 → Go HTTP 端点

`src/services/backendClient.js` 是浏览器端唯一的后端 HTTP 封装（`BASE_URL = REACT_APP_HELIA_URL || http://localhost:3456`）。

| 方法 | HTTP 请求 | Go 后端支持情况 |
|------|-----------|------------------|
| `ping()` | `GET /api/ping` | ✅ |
| `getStatus()` | `GET /api/p2p/status` | ✅ |
| `getPeers()` | `GET /api/p2p/peers` | ✅ |
| `fetchDBs()` / `fetchMonthDBs()` | `GET /api/dbs` | ✅ |
| `dbNamedPut(name, doc)` | `POST /api/db/{name}/put` | ✅ |
| `dbNamedGet(name, id)` | `GET /api/db/{name}/get/{id}` | ✅ |
| `dbNamedAll(name)` | `GET /api/db/{name}/all` | ✅ |
| `dbCompanyPut(companyId, doc)` | `POST /api/db/{companyId}/put` | ✅（普通命名库） |
| `dbCompanyGet(companyId, id)` | `GET /api/db/{companyId}/get/{id}` | ✅ |
| `dbCompanyAll(companyId)` | `GET /api/db/{companyId}/all` | ✅ |
| `dbCompaniesPut/Get/All` | `POST /api/db/companies/put`、`GET /api/db/companies/get/{id}`、`GET /api/db/companies/all` | ✅ |
| `dbMonthlyPut(month, doc)` | `POST /api/db/{YYYY-MM}/put` | ✅（月份库必须在配置中） |
| `dbMonthlyAll(month)` | `GET /api/db/{YYYY-MM}/all` | ✅ |
| `dbPut(doc)` / `dbGet(id)` / `dbAll()` | legacy `/api/db/put`、`/api/db/get/{id}`、`/api/db/all` | ❌（当前多库配置下未注册） |

> 注意：当前 Go 后端不提供 PubSub 和图片上传代理路由。生产路径中：
> - 图片：前端 `ipfsService.uploadImage()` 直连 Kubo `add`，再把元数据 `dbNamedPut('images', meta)`；
> - 实时通知：前端 `ipfsClient.pubsub*` 直连 Kubo `/api/v0/pubsub/*`，不经过 3456 后端。

### 3.2 常用数据库（`orbit-config.json` 的 `dbs`）

| 名称 | 用途（依据前端调用） |
|------|----------------------|
| `users` | 用户数据 |
| `companies` | 公司库（`orbitCompanyService` / `dbCompanies*`，`_id` 为公司 id 字符串） |
| `companyRelated` | 公司关联信息（`companyRelatedService`，`_id` 为公司 id） |
| `orbitdt` | 测试/通用数据 |
| `2026-07` … `2027-06` | **按月分库**，存文章索引 |
| `CommonQA` | 常见问答 |
| `images` | 图片元数据（`ipfsService.uploadImage`，`_id` 为图片 CID） |

> 新增月份库需要修改 `orbit-server/orbit-config.json` 的 `dbs` 数组并重启后端；
> 未配置的月份写入会返回 `404 unknown database: {YYYY-MM}`。

### 3.3 文档结构示例

**按月文章索引**（`ipfsDB.saveMarkdown` → `dbMonthlyPut(month, doc)`）：

```json
{
  "_id": "bafkreif...",
  "title": "文章标题",
  "companyId": "10086",
  "owner": { "publicKey": "...", "signature": "...", "algorithm": "...", "timestamp": 1776312345678 },
  "timestamp": 1776312345678,
  "content": "{\"id\":\"...\",\"title\":\"...\",\"content\":\"markdown...\"}"
}
```

- `_id` = 文档内容在 IPFS 上的 CID（`upload` 使用 `pin: true, cidVersion: 1`）；
- `content` 是完整文章 JSON 的**字符串**，前端同步时无需再回源 IPFS 读正文。

**图片元数据**（`dbNamedPut('images', meta)`）：

```json
{
  "_id": "bafkrei...",
  "type": "image",
  "mimeType": "image/png",
  "size": 12345,
  "timestamp": 1776312345678
}
```

### 3.4 典型调用流程

```
保存文章：
  ipfsClient.upload(docData)            → POST /api/v0/add（Kubo，pin + CIDv1）
  ipfsClient.pubsubPublish(topic, {...})→ POST /api/v0/pubsub/pub（Kubo，失败不影响保存）
  backendClient.dbMonthlyPut(month, doc)→ POST /api/db/{YYYY-MM}/put（失败会向上抛出）

上传图片：
  ipfsClient.upload(buffer)             → POST /api/v0/add
  backendClient.dbNamedPut('images', m)→ POST /api/db/images/put（失败仅告警）

启动同步（App.js）：
  backendClient.fetchMonthDBs()         → GET /api/dbs → 过滤 YYYY-MM
  backendClient.dbMonthlyAll(month)     → GET /api/db/{month}/all（逐月串行）
```

---


## 4. Kubo IPFS HTTP API（`:5001/api/v0`）

前端通过 `kubo-rpc-client`（`src/services/ipfsDB.js`）**从浏览器直连** Kubo，不经过 3456 后端。
地址来自 `REACT_APP_IPFS_URL`（默认 `http://localhost:5001/api/v0`）。
Kubo HTTP RPC 的调用方式为 `POST {base}/<method>?arg=...`（`kubo-rpc-client` 内部即使用 POST）。

| 前端方法（`ipfsClient`） | Kubo 端点 | 说明 |
|--------------------------|-----------|------|
| `connect()` | `POST /api/v0/id` | 连接探测，取节点信息 |
| `upload(data)` | `POST /api/v0/add?pin=true&cid-version=1` | 上传内容；固定数据、输出 CIDv1；返回 `{ cid, size }` |
| `read(cid)` | `POST /api/v0/cat?arg={cid}` | 读取并拼成字符串（文档 JSON） |
| `readRaw(cid)` | `POST /api/v0/cat?arg={cid}` | 读取原始字节（图片等） |
| `exists(cid)` | `POST /api/v0/block/stat?arg={cid}` | 能取到即 `true`，异常即 `false` |
| `getStats()` | `POST /api/v0/repo/stat` | 返回 `{ repoSize, numObjects }`（`kubo-rpc-client` 中为 `BigInt`） |
| `pubsubSubscribe(topic)` | `POST /api/v0/pubsub/sub?arg={topic}` | 流式订阅；前端写入内存队列 |
| `pubsubPublish(topic, msg)` | `POST /api/v0/pubsub/pub?arg={topic}` | `msg` 为对象时先 `JSON.stringify` |

> - PubSub 需要 Kubo 以 `--enable-pubsub-experiment` 启动（`npm run ipfs` 已带该参数），否则 `pubsub` 相关调用报错。
> - 前端使用的主题：`test_up_cid_12345`（新文档 CID 通知，`{cid, title, timestamp}`）、
>   `test_sum_cid_12345`（`pubsubAggregator` 的汇总/去重消息）。
> - `pubsubPop(topic)` / `pubsubUnsubscribe(topic)` / `pubsubQueues()` 是**纯前端内存操作**，
>   不产生 HTTP 请求。
> - `upload` 与 `exists` 的请求示例：

```bash
# 上传（返回 NDJSON，每行 { Name, Hash, Size }）
curl -X POST "http://localhost:5001/api/v0/add?pin=true&cid-version=1" -F file=@./example.txt

# 读取
curl -X POST "http://localhost:5001/api/v0/cat?arg=bafkrei..."

# 发布 / 订阅 pubsub
curl -X POST "http://localhost:5001/api/v0/pubsub/pub?arg=test_up_cid_12345" --data '{"cid":"bafkrei...","title":"标题","timestamp":0}'
curl -X POST "http://localhost:5001/api/v0/pubsub/sub?arg=test_up_cid_12345"
```

> 部署时若使用反向代理（例如 `.env` 中 `REACT_APP_IPFS_URL=https://<domain>/api/v0`），
> 需要把 `/api/v0/*` 转发到 Kubo 的 `127.0.0.1:5001`。

## 5. 端点速查表

| 服务 | 方法 | 路径 | 功能 |
|------|------|------|------|
| Go | `GET` | `/api/ping` | 健康检查 |
| Go | `GET` | `/api/p2p/status` | 节点状态 |
| Go | `GET` | `/api/p2p/peers` | 对等节点列表 |
| Go | `GET` | `/api/dbs` | 已打开的数据库名列表 |
| Go | `POST` | `/api/db/{name}/put` | 写入文档 |
| Go | `GET` | `/api/db/{name}/get/{id}` | 按 `_id` 读取文档 |
| Go | `GET` | `/api/db/{name}/all` | 读取全部文档 |
| Kubo | `POST` | `/api/v0/id` | 连接探测 |
| Kubo | `POST` | `/api/v0/add` | 上传内容（`pin=true&cid-version=1`） |
| Kubo | `POST` | `/api/v0/cat` | 读取内容 |
| Kubo | `POST` | `/api/v0/block/stat` | 判断 CID 是否存在 |
| Kubo | `POST` | `/api/v0/repo/stat` | 仓库统计 |
| Kubo | `POST` | `/api/v0/pubsub/pub` | 发布 PubSub 消息 |
| Kubo | `POST` | `/api/v0/pubsub/sub` | 订阅 PubSub 消息 |

## 6. 排查要点

| 现象 | 可能原因 / 处理 |
|------|-----------------|
| `curl /api/ping` 连不上 | Go 后端未启动或端口不是 3456：先启动 ipfs，再运行 backend |
| `404 {"error":"unknown database: xxx"}` | 库名不在 `orbit-server/orbit-config.json` 的 `dbs` 中；新增按月库需改配置并重启 |
| `400 {"error":"missing db name and action"}` | 误用了 legacy `/api/db/put`；当前 Go 多库配置不注册该路由，改用 `/api/db/{name}/put` |
| `dbNamedGet` 返回 `null` | 文档 `_id` 不存在或写入时未带 `_id` |
| `/api/pubsub/*` 通过 3456 端口访问失败 | PubSub 应由前端直连 Kubo 的 `/api/v0/pubsub/*`，不经过 Go 后端 |
