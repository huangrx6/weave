// Public labels only. Unrecognised subjects keep the calling view’s neutral glyph.
export function iconFor(label: string, fallback = 'light') {
  for (const [pattern, icon] of icons) if (pattern.test(label)) return icon;
  return fallback;
}
const icons: [RegExp, string][] = [
  [/可靠|稳定|准确|验收|通过|标准|核对/u, 'verify'], [/节省|费用|成本|省\s*token/iu, 'coin'],
  [/语气|口吻|对白|旁白|讲述|措辞/u, 'chat'], [/节奏|频率|间隔|时机|节拍/u, 'clock'],
  [/笔触|笔画|画笔|手绘|草图|画图/u, 'pencil'], [/图解|排版|画布|配色/u, 'palette'],
  [/思考|推理|想法|思路|灵感/u, 'light'], [/架构|通道|链路|分支|结构/u, 'route'],
  [/图书|纸质书|电子书|书籍|阅读|读书|教材|课本|课程|章节|笔记本|\bbook\b/i, 'book'],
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
  [/命令|构建|终端|测试|检查与构建/, 'terminal'], [/编辑|写入|补丁/, 'pencil'],
  [/锁|安全|权限|TLS|验证|登录/i, 'lock'], [/加载|速度|延迟|耗时|时长|时间|首字节|下载|响应/i, 'clock'],
  [/浏览|页面|客户端|屏幕|网站|桌面|前端|UI|app/i, 'screen'], [/用户|访客|客户/, 'person'],
  [/服务|接口|后端|API|数据库|缓存/i, 'server'], [/网络|DNS|地址|域名|云/i, 'cloud'],
  [/成员|团队|分工/, 'group'], [/任务进度|里程碑/, 'flag'],
  [/复测|复查|检查|搜索|定位|查找|核对/, 'search'], [/路径|流程|传递|路由/, 'route'],
  [/构建|体积|大小|资源|依赖|包/, 'box'], [/修|改|工具|命令/, 'tool'],
  [/读取|文件|保存|内容|文档|数据/, 'document'], [/颜色|样式|风格/, 'palette'],
  [/成功|完成|交付|结果/, 'flag'],
];
