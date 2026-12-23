// Public labels only. Unrecognised subjects keep the calling view’s neutral glyph.
export function iconFor(label: string, fallback = 'marker') {
  const event = eventIcon(label);
  if (event) return event;
  for (const [pattern, icon] of icons) if (pattern.test(label)) return icon;
  return fallback;
}
const icons: [RegExp, string][] = [
  [/^(?:场地|场馆|演出场地|剧场|体育馆|展馆)$/u, 'building'],
  [/^(?:乐队|演出|演唱会|音乐节|演奏曲目)$/u, 'music'],
  [/^(?:出场顺序|出场安排|出场记录|演出安排|节目单|演出记录)$/u, 'document'],
  [/咨询台|问询处|咨询处|问询台/u, 'chat'],
  [/值班台|服务台|接待台/u, 'person'],
  [/修补台|修补处|维修点|维修台/u, 'tool'],
  [/^(?:排练厅|排练室|会议室|练习室|活动室|影厅|琴房|教室)(?:\s+[A-Za-z_]+)?$/u, 'room'],
  [/^(?:剧团|乐团|合唱团|社团|舞团|班级|团队)(?:\s+[A-Za-z_]+)?$/u, 'group'],
  [/^(?:设备|器材|道具|物品|工具|器具)(?:\s+[A-Za-z_]+)?$/u, 'box'],
  [/^(?:预订|预定|预约|排期|预约记录|预订记录|租借记录|借用明细|借出明细|领用明细|预约明细|借还记录)(?:\s+[A-Za-z_]+)?$/u, 'document'],
  [/^(?:场馆|馆区|机构|学校|公司|教学楼|办公楼|楼栋|园区|校区|医院|分院|剧院|大楼|分馆)$/u, 'building'],
  [/^(?:房间|教室|排练室|会议室|客房|诊室|录音室|自习室|琴房|练习室|展厅|影厅|放映厅|演播室)$/u, 'room'],
  [/^(?:摊位|摊点|商铺|分店|铺位|书摊)$/u, 'store'],
  [/^(?:专辑|唱片|曲目|歌曲|乐曲|音轨)$/u, 'music'],
  [/^(?:直播间|频道|视频频道|直播频道)$/u, 'screen'],
  [/^(?:直播|直播场次|直播节目|播出|开播)$/u, 'broadcast'],
  [/^(?:主播|指导教师|辅导员|讲解员|管理员|志愿者|参与者|预约人|借用人|嘉宾|艺人|歌手|作曲家|演奏者)$/u, 'person'],
  [/^(?:入社记录|认养记录|借出记录|借还记录|报名表|借阅单|预约单|明细|借用单|借用明细|报修单|维修记录|收藏记录)$/u, 'document'],
  [/^(?:库房|仓库|书库|工具间)$/u, 'shelf'],
  [/^(?:商品|货品|包裹|产品|货物|物品)$/u, 'box'],
  [/^(?:活动|场次|团购活动|团购场次|排课)$/u, 'clock'],
  [/^(?:书|书目|书籍|课程|学科|教材|课本|图书|科目)$/u, 'book'],
  [/^(?:团长|运动员|队长|裁判|教练|教师|会员|学员|作者|导师|讲师|用户|员工|家长)$/u, 'person'],
  [/^(?:班|班级|部门|院系|社团|组织|院校|球队|剧团)$/u, 'group'],
  [/^(?:报名|选课|订单|订单明细|合同|登记|选课记录|报名记录|借阅记录|借用记录|借书记录|预约记录)$/u, 'document'],
  [/^(?:副本|实体副本|馆藏副本|复本)$/u, 'copies'],
  [/\bER(?:D|\s*diagram)?\b|实体关系|实体联系|ER\s*图|一对多|多对多|外键/iu, 'entities'],
  [/流程图|决策树|工作流|分支条件|(?:方框|框线|方块)(?:和|加)?箭头图|\bflowchart\b/iu, 'flowchart'],
  [/^(?:未通过|不通过|被驳回|已拒绝)$|(?:审核|复核|审批|评审|验收|校验|验证|检查)(?:未通过|不通过|失败|被拒|被驳回)/u, 'rejected'],
  [/组队|分组|队员|合作者|组员|协同|团队|小组|\b(?:team|members?)\b/iu, 'group'],
  [/送印|印刷|打印(?:机|出|成|稿|文件|照片|材料|表格|纸质)|^打印[。！]?$/u, 'printer'],
  [/(?:照片|图片|相片)(?:的)?(?:尺寸|分辨率|大小)/u, 'picture'],
  [/审核|复核|校对|审批|评审|审查|核对|清点|找一找|找一次|\breview\b/iu, 'search'],
  [/退回|返工|重提|重新提交|重试|重做|撤销|撤回|递补|回滚|恢复原状|\bretry\b/iu, 'route'],
  [/打电话|电话(?:通知|联系|提醒)|致电|拨打|打给/u, 'phone'],
  [/拍照|拍摄照片|相机|照相/u, 'camera'],
  [/证件|身份证|学生证|校园卡|准考证|借阅证|工作证|会员卡|通行证/u, 'id-card'],
  [/多人|两人|三人|多方|多位|两位|双方/u, 'group'],
  [/标签|吊牌|价签/u, 'tag'],
  [/货架|自提架|置物架|书架|取件架/u, 'shelf'],
  [/申报|征集|登记|报名|单据|表单|档案|资料|记录表|提交申请/u, 'document'],
  [/断网|掉线|断开连接|网络中断|\boffline\b/iu, 'offline'],
  [/协同编辑|协作编辑|共同编辑|同时(?:修改|编辑|改|写)|多人协作|共同创作/u, 'group'],
  [/在线文档|文档编辑|文档版本|修订记录/u, 'document'],
  [/书写|上色|涂色|透墨|笔墨/u, 'pencil'],
  [/书签|纸张|卡纸|棉纸|皮纸|纸样/u, 'document'],
  [/退款|退费|支付|扣费|付款|收款|缴费|结算|赔付|预算|金额|价格|费用/u, 'coin'],
  [/通知|提醒|告警|报警/u, 'notification'],
  [/钟形曲线|正态分布|高斯分布|\b(?:normal distribution|bell curve)\b/iu, 'bell'],
  [/扫码|二维码/u, 'qr'],
  [/宠物|猫咪|小狗|犬只|幼犬|猫狗/u, 'paw'],
  [/预约|排期|改期|候补|排队|等候|时段|排课|日期|日程|日历|截止|到期|历史|约定.{0,10}时间/u, 'clock'],
  [/居民|同学|学生|老师|主人|来访者|顾客|读者|前台|职员|医生|兽医|观众|乘客/u, 'person'],
  [/损坏|破损|报修/u, 'tool'],
  [/(?:少|缺|丢失|缺少|缺失)(?:零件|配件|附件)/u, 'search'],
  [/借用|借出|借还|再借|归还(?!人)|退还/u, 'route'],
  [/借阅|续借|还书|馆藏/u, 'book'],
  // A person giving directions isn't a shell command.
  [/下达命令|下命令|发号施令|发口令|喊口令|听口令/u, 'chat'],
  [/志愿者|工作人员|场务|演员|领队|负责人|主持人|快递员|宿管|保卫人员/u, 'person'],
  [/协作|协调|交接|人手|排班/u, 'group'],
  [/道具|物料|物资|器材/u, 'box'],
  [/换景|走位|动线|进场|退场/u, 'route'],
  [/候场|倒计时|开场前/u, 'clock'],
  [/硬盘|磁盘|备份盘|移动存储|\b(?:HDD|SSD|hard drive)\b/iu, 'database'],
  [/\bNAS\b|网络存储/iu, 'server'], [/笔记|便签|会议记录/u, 'book'],
  [/同步|合并|版本冲突/u, 'route'],
  [/音速|声速|雷声|声波|响声|回声|声音|听到/u, 'music'], [/落地灯|台灯|夹灯|壁灯|吊灯|光线|闪电|光速|发光|照明/u, 'light'],
  [/温度|温差|加热|热量|实验|反应物/u, 'flask'], [/气流|风向|风速|气压|压差|室外风/u, 'cloud'],
  [/位图|像素图|截图|快照|\b(?:png|jpe?g|webp|snapshot|bitmap)\b/iu, 'picture'],
  [/矢量|向量|\b(?:svg|vector)\b/iu, 'vector'],
  [/录像|录屏|视频回放|\b(?:mp4|webm|mov)\b/iu, 'film'],
  [/打印|排印|\b(?:pdf|docx?|markdown|txt|rtf)\b/iu, 'document'],
  [/事件流|事件序列|操作记录|修订历史|时间线|\b(?:timeline|event stream)\b/iu, 'route'],
  [/渲染引擎|\b(?:canvas|webgl|webgpu)\b/iu, 'palette'],
  [/嵌入式浏览器|内置浏览器|网页|\b(?:html|dom|webview)\b/iu, 'screen'],
  [/服务端|远端服务|服务器|\b(?:server|backend)\b/iu, 'server'],
  [/磁盘|本机存储|数据库|\b(?:sqlite|indexeddb|postgresql|mysql)\b/iu, 'database'],
  [/教学|讲清|讲给|讲解|讲述|复述|对话|表达/u, 'chat'], [/读到|反复看|阅读|重读/u, 'book'],
  [/记忆|记住|回忆|提取练习/u, 'box'], [/动机|效应|理解|认知|想象/u, 'light'],
  [/路网|路线|导航|路口|转弯/u, 'route'], [/地标|坐标|方位/u, 'map'],
  [/焦点|聚焦|锚定|指向/u, 'cursor'], [/改写|更正|修订/u, 'pencil'],
  [/静音|声音|朗读|听觉/u, 'music'], [/遮蔽|辨认|诊断/u, 'search'], [/收尾|终点/u, 'flag'],
  [/交互/u, 'cursor'], [/设计/u, 'pencil'], [/流式|增量|新内容/u, 'route'],
  [/视口|可视区|\bviewport\b/iu, 'screen'],
  [/跟读|跟随|自动滚动/u, 'cursor'], [/回答|提问|答复/u, 'chat'], [/模型|推理服务/u, 'server'],
  [/结论|准确性/u, 'verify'], [/读者|用户/u, 'person'], [/引文|引用|出处/u, 'document'],
  [/阅读|翻看|章节|原段|原文/u, 'book'], [/滚动|跳转|拖动|鼠标|选中|光标|悬停/u, 'cursor'],
  [/协议|规则|约定/u, 'document'], [/等待|实时|时序|调度/u, 'clock'], [/保护|隐私|敏感/u, 'lock'],
  [/可靠|稳定|准确|验收|通过|标准|核对/u, 'verify'], [/节省|费用|成本|省\s*token/iu, 'coin'],
  [/语气|口吻|对白|旁白|讲述|措辞/u, 'chat'], [/节奏|频率|间隔|时机|节拍/u, 'clock'],
  [/笔触|笔画|画笔|手绘|草图|画图/u, 'pencil'], [/图解|排版|画布|配色/u, 'palette'],
  [/思考|推理|想法|思路|灵感/u, 'light'], [/架构|通道|链路|分支|结构/u, 'route'],
  [/图书|纸质书|电子书|二手书|旧书|书市|书籍|阅读|读书|教材|课本|课程|章节|笔记本|\bbook\b/i, 'book'],
  [/实验|试剂|化学|科研|研究所|实验室|\blab\b/i, 'flask'], [/盆栽|种子|种植|植物|花园|发芽|幼苗|绿植/, 'plant'],
  [/地球|环球|全球|地理|海外|国际站/, 'globe'], [/住所|家中|家里|回家|房屋|住宅|公寓|住宿|酒店|^家$/, 'house'],
  [/店铺|商店|门店|商场|集市|餐厅|超市|便利店|\bstorefront\b/i, 'store'],
  [/快递|货车|卡车|运输|配送|物流|仓库发货|送货|发货|\btruck\b/i, 'truck'],
  [/火车|高铁|慢车|班车|车站|地铁|列车|动车|乘车|\btrain\b/i, 'train'],
  [/飞机|机场|航班|飞行|起飞|降落|登机|\bflight\b/i, 'plane'], [/地图|景点|目的地|游览|旅行|行程|观光/, 'map'],
  [/登山|爬山|看日出|山顶|徒步|山脚|山峰|露营/, 'hill'], [/咖啡|午餐|午饭|早餐|早饭|晚餐|下午茶|休息|茶歇/, 'cup'],
  [/成本|费用|报价|利润|支出|收入|预算|储蓄|存款|付款|支付|退款|结算|金额|消费|营收|价格/, 'coin'],
  [/购物|下单|订单|商品|采购|买入|购买|结账/, 'bag'], [/听歌|音乐|音频|播客|耳机|配乐|录音|语音/, 'music'],
  [/电影|视频|短片|拍摄|分镜|镜头|影片|素材|动画/, 'film'],
  [/网关|路由器|gateway|router/i, 'gateway'], [/选择|点选|点击|select/i, 'cursor'],
  [/数据库|落库|入库|存储|database/i, 'database'], [/校验|验证|核验/i, 'verify'],
  [/解析|提取|parse/i, 'parse'], [/消息|发送|邮件|email/i, 'mailbox'], [/问答|聊天|对话|chat/i, 'chat'],
  [/首屏|耗时|时延|延时|延迟/, 'clock'], [/下载|download/i, 'download'], [/响应|性能|测速|latency/i, 'gauge'], [/图片|参考图|插图|照片|图像|image/i, 'picture'],
  [/上传|上载|upload/i, 'export'], [/绘图|绘制|创作|画布|画板/, 'palette'], [/文字|文本|段落|文案/, 'document'],
  [/首帧|预览|全屏|窗口|显示器|画面/, 'screen'], [/云端|降雨|下雨|雨天|天气/, 'cloud'],
  [/本地版|本地存储|离线版|缓存/, 'database'], [/请求|组装|封装|打包|装配/, 'box'],
  [/命令|构建|终端|测试|检查与构建/, 'terminal'], [/编辑|修改|改动|写入|补丁/, 'pencil'],
  [/锁|安全|权限|TLS|验证|登录/i, 'lock'], [/加载|速度|延迟|耗时|时长|时间|首字节|下载|响应/i, 'clock'],
  [/浏览|页面|客户端|屏幕|网站|桌面|前端|\b(?:UI|app)\b/i, 'screen'], [/用户|访客|客户/, 'person'],
  [/服务(?!台|点|中心|处|人员)|接口|后端|API|数据库|缓存/i, 'server'], [/网络|DNS|域名|云端/i, 'cloud'],
  [/成员|团队|分工/, 'group'], [/任务进度|里程碑/, 'flag'],
  [/复测|复查|检查|搜索|定位|查找|核对/, 'search'], [/路径|流程|传递|路由/, 'route'],
  [/构建|体积|大小|资源|依赖|软件包|包裹/, 'box'], [/维修|修理|报修|修复|工具/, 'tool'],
  [/读取|文件|保存|内容|文档|数据/, 'document'], [/颜色|样式|风格/, 'palette'],
  [/成功|完成|交付|结果/, 'flag'],
];

// Repeated subjects may share a symbol. A sibling's position is never
// evidence for a different object, or for a successful verification.
export function branchIcons(labels: string[], fallback = 'marker') {
  return labels.map(label => {
    const icon = iconFor(label, fallback);
    return icon === 'verify' ? 'search' : icon;
  });
}

// Under a shared subject, draw the operation. The same damaged item
// can be photographed, labelled and signed for without being repaired.
const operations: [RegExp, string][] = [
  [/贴.{0,5}(?:标|签|条)|挂牌/u, 'tag'],
  [/上架|归架|放回.{0,6}架/u, 'shelf'],
  [/(?:放|移|装|搬).{0,6}(?:筐|箱|盒|篮)/u, 'box'],
  [/核对|核实|核验|查验|查看|检查|清点|查找|比对|找一找/u, 'search'],
  [/签字|签名|签收|填写|填上|写下|写明|写清|注明|记下|标注|手写/u, 'pencil'],
  [/贴.{0,8}(?:标签|标记|吊牌|便签)|打标签/u, 'tag'],
  [/拍照|拍摄照片|照相/u, 'camera'],
  [/打电话|电话(?:联系|通知)|致电|拨打/u, 'phone'],
  [/等候|等待|约定.{0,12}(?:时间|日期)/u, 'clock'],
  [/通知|提醒|上报|报备|告知/u, 'notification'],
  [/问清|询问|沟通|说出|说明|提问|告诉/u, 'chat'],
];

export function actionIcon(text: string) {
  const action = text.split(/[。；;\n]/u, 1)[0];
  let first = Infinity, symbol = '';
  for (const [pattern, icon] of operations) {
    const match = pattern.exec(action);
    if (!match || match.index >= first || /(?:不要|不必|别|无需|不能|禁止|不用|未|不)$/u.test(action.slice(0, match.index))) continue;
    first = match.index;
    symbol = icon;
  }
  return symbol || branchIcons([text], '')[0];
}

// A condition may introduce an explicit outcome. Otherwise keep the
// illustration on the step name. The body often describes a different
// operation for exceptions and must not supply a missing pictogram.
export function stepIcon(label: string, detail: string) {
  const outcome = detail.match(/^→\s*([^→，,。；;]+)/u)?.[1];
  const subject = outcome || label;
  if (/^分类|^分拣|按.+(?:分类|分堆|归类)/u.test(subject)) return 'sort';
  if (/上架|摆放|陈列|摆摊|摆上|归架/u.test(subject)) return 'shelf';
  if (/装袋|分袋|入袋|封袋|袋装|袋里|袋内/u.test(subject)) return 'bag';
  if (/装箱|分箱|装盒|封箱|打包/u.test(subject)) return 'box';
  if (/贴签|贴标|价签|箱签|吊牌/u.test(subject)) return 'tag';
  if (/勾选|打勾|漏勾|补勾|忘勾|漏登|补登/u.test(subject)) return 'document';
  if (/复点|清点|点数|盘点/u.test(subject)) return 'search';
  if (/漏签|补签|忘签|未签字/u.test(subject)) return 'pencil';
  if (/少件|缺件|漏装|少装|漏发/u.test(subject)) return 'search';
  if (/尺码|尺寸|测量|量尺|不合身/u.test(subject)) return 'ruler';
  if (/姓名|名字/u.test(subject) && /漏|缺|忘|写错/u.test(subject)) return 'id-card';
  if (/报名|登记|建档|造册/u.test(subject)) return 'document';
  if (/签字|签名|签收|签领/u.test(subject)) return 'pencil';
  return branchIcons([subject])[0];
}

// An actor and a failure often occur in the same title. Match a named
// event before any actor ("服务端", "浏览器") and keep the same glyph
// in the live trail, the chapter map and the source branch.
const events: [RegExp, string][] = [
  [/(?:确认|回执|回包|响应|应答|\back\b)(?:消息|信号|包)?(?:没收到|未收到|没到|未到|丢失|丢了|超时)|(?:未收到|没收到|丢失)(?:服务端的?)?(?:确认|回执|回包)/iu, 'lost-ack'],
  [/(?:重复|多次|多重|多份)(?:订阅|绑定|注册监听)|(?:订阅|通知名单|接收名单|收件人|订阅者).{0,14}(?:重复|多次|两次|两份|多条)/u, 'subscriptions'],
  [/(?:多个|多条|不同|多种|两个|多路|不同的)(?:通知|消息|推送|发送|提醒)?(?:来源|渠道|通道|入口)|多渠道|多来源|多路推送/u, 'sources'],
  [/(?:不同|多个|两台|多台|多部|几台|多)(?:登录|登陆|在线|终端)?(?:设备|会话|客户端|手机)|多端(?:登录|在线|推送)|跨设备/u, 'devices'],
  [/幂等|去重|唯一(?:身份|标识|编号)|(?:稳定|操作|请求|消息|事务|唯一)\s*(?:ID|标识符)/iu, 'identity'],
  [/回环|循环(?:触发|发送|提交|写入)|重放|重复(?:提交|发送|写入|应用|执行|消费|插入|渲染)|(?:重|补|再)发(?:请求|消息|操作|记录|机制|时|后|$)|各(?:执行|生效)一次/u, 'replay'],
  [/(?:整篇|整段|整份|全量|直接|强制|版本|旧值|数据|内容|被)覆盖|覆盖(?:掉|写入?|新版本|新内容)|旧数据.{0,4}写回|后写覆盖|最后写入|最后一次写入|后写入.{0,8}覆盖/u, 'overwrite'],
  [/合并(?:冲突|策略|粒度|逻辑|算法)|冲突合并|冲突副本|并发(?:写|冲突|合并)|写入竞态|版本冲突/u, 'merge'],
  [/双向同步|双向备份|双向复制/u, 'sync'],
  [/离线(?:各自)?(?:修改|编辑|操作|状态|保存)|未联网|同步失败|同步中断/u, 'offline'],
  [/重复(?:显示|出现|创建|添加)|显示重复|来源.{0,4}重复|重复.{0,8}新建|(?:写入|添加)了?两次|多个(?:来源|位置)|产生的副本/u, 'copies'],
  [/权限|无权(?:写入|访问)|只读|仅查看|拒绝访问/u, 'lock'],
  [/时区|夏令时|时钟/u, 'clock'],
  [/重新上传|重复上传/u, 'replay'],
  [/最近删除|回收站|删除(?:记录|操作|标记|丢失|不留痕)|墓碑标记|误删/u, 'discard'],
  [/旧版本|版本号|版本(?:差异|错位|历史|不一致|过旧|落后)|基准版本|版本回退|新旧版本/u, 'versions'],
  [/待发队列|消息队列|上传队列|本地队列|离线队列|任务队列|队列积压/u, 'queue'],
  [/显示问题|乐观\s*UI|本地显示|界面渲染/iu, 'screen'],
  [/本地缓存|离线缓存|浏览器缓存|缓存(?:来源|过期|未更新|不一致|污染)|旧缓存/u, 'database'],
];
function eventIcon(label: string) {
  if (label.length > 96) return;
  for (const clause of label.split(/[，,；;。\n]/u)) {
    for (const [match, icon] of events) if (match.test(clause)) return icon;
  }
}

// Read the issue in its own clause. Later clauses frequently describe
// downstream work that was already done or no longer needs doing.
export function issueIcon(label: string) {
  const clauses = label.split(/[，,。；;\n]/u);
  for (const part of clauses) {
    const subject = part.split(/发现|查出|遇到/u).at(-1)!.trim();
    if (!subject) continue;
    const event = eventIcon(subject);
    if (event) return event;
    if (/尺码|尺寸|错码|不合身/u.test(subject)) return 'ruler';
    if (/标签|贴标|贴签|漏贴|错标/u.test(subject)) return 'tag';
    if (/漏签|补签|忘签|未签|签字|签名/u.test(subject)) return 'pencil';
    if (/漏登|未登|补登|登记|勾选|打勾/u.test(subject)) return 'document';
    if (/丢失|错误|不对|不一致|故障|失效|失败|异常|过期|丢了|漏|忘|错|缺|不足/u.test(subject)) {
      const icon = stepIcon(subject, '');
      if (icon !== 'marker') return icon;
    }
  }
  return stepIcon(label, '');
}
