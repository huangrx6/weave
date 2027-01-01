// Cover IDs are stored per project. Keep them stable when changing the style or theme order.
export const projectCoverCatalog: {
  name: string;
  themes: { title: string; covers: Record<string, string> }[];
}[] = [
  { name: '彩绘手记', themes: [
    { title: '童趣拾光', covers: {
      arcade: '游戏机', balloon: '热气球', biplane: '双翼飞机', bonsai: '盆景',
      cablecar: '缆车', camera: '相机', chess: '国际象棋', cinema: '电影',
      compass: '指南针', crane: '纸鹤', factory: '工厂', ferry: '渡轮',
    } },
    { title: '日常灵感', covers: {
      computer: '复古电脑', sketchbook: '速写本', lamp: '台灯', radio: '收音机',
      latte: '拉花咖啡', books: '书堆', clock: '闹钟', letter: '花信',
      accordion: '手风琴', monstera: '龟背竹', cake: '草莓蛋糕', toolbox: '工具箱',
    } },
    { title: '户外漫游', covers: {
      backpack: '登山包', bicycle: '花篮单车', cabin: '山间木屋', whale: '跃鲸',
      lantern: '营灯', fox: '小睡的狐狸', sunflower: '向日葵', camper: '旅行房车',
      kite: '风筝', moon: '晚安月亮', mushrooms: '林间蘑菇', telescope: '望远镜',
    } },
    { title: '海岸奇遇', covers: {
      octopus: '蓝章鱼', crab: '红螃蟹', reeffish: '珊瑚鱼', shells: '双贝壳',
      turtle: '小海龟', lifebuoy: '救生圈', shrimp: '红虾', treasuremap: '藏宝图',
      orca: '虎鲸', jellyfish: '粉水母', bottle: '漂流瓶', anchor: '船锚',
    } },
  ] },
  { name: '层叠纸景', themes: [
    { title: '纸上风光', covers: {
      greenhouse: '温室', lab: '实验室', lighthouse: '灯塔', mill: '水车',
      mountains: '群山', museum: '博物馆', observatory: '天文台', pagoda: '宝塔',
      paint: '绘画', pavilion: '现代住宅', record: '唱片机', robot: '机器人',
    } },
    { title: '山川远景', covers: {
      snowpeak: '樱花雪峰', volcano: '火山', waterfall: '瀑布', arch: '红岩拱门',
      glacier: '冰川', terraces: '梯田', cactus: '仙人掌', cliffs: '海崖',
      maple: '秋枫', bamboo: '竹林', canyon: '峡谷', island: '椰林小岛',
    } },
    { title: '街巷漫步', covers: {
      stonebridge: '石拱桥', phonebooth: '电话亭', clocktower: '钟楼', cafe: '咖啡馆',
      castle: '城堡', torii: '鸟居', bookstore: '街角书店', cathedral: '教堂',
      circus: '马戏团', moongate: '月洞门', skyline: '城市天际线', station: '小站',
    } },
    { title: '花鸟四季', covers: {
      lotus: '荷花', heron: '仙鹤', pine: '崖松', wisteria: '紫藤',
      hydrangea: '绣球花', blossom: '樱花', koi: '锦鲤', camellia: '山茶花',
      swan: '天鹅', mapleleaf: '红枫叶', ginkgo: '银杏', peony: '牡丹',
    } },
  ] },
  { name: '微缩工坊', themes: [
    { title: '袖珍世界', covers: {
      rocket: '火箭', rover: '探测车', sailboat: '帆船', sewing: '缝纫机',
      stadium: '体育场', submarine: '潜艇', synth: '合成器', tent: '帐篷',
      train: '列车', treehouse: '树屋', typewriter: '打字机', windmill: '风车',
    } },
    { title: '交通模型', covers: {
      loader: '装载机', hotrod: '改装车', seaplane: '水上飞机', scooter: '小摩托',
      taxi: '出租车', shuttle: '航天飞机', helicopter: '直升机', steamer: '蒸汽船',
      truck: '货车', racer: '方程式赛车', airship: '飞艇', snowplow: '铲雪车',
    } },
    { title: '影音时光', covers: {
      moviecamera: '摄影机', microphone: '麦克风', headphones: '耳机', guitar: '电吉他',
      piano: '钢琴', drum: '小鼓', television: '电视机', trumpet: '小号',
      vinyl: '黑胶唱片', cassette: '磁带', clapper: '场记板', joystick: '摇杆',
    } },
    { title: '创客桌面', covers: {
      robotarm: '机械臂', drill: '电钻', paintcan: '油漆桶', fan: '电风扇',
      keyboard: '机械键盘', tower: '电脑主机', magnifier: '放大镜', microscope: '显微镜',
      telephone: '拨盘电话', printer: '照片打印机', safe: '保险箱', bulb: '灯泡',
    } },
  ] },
  { name: '像素乐园', themes: [
    { title: '奇幻冒险', covers: {
      sword: '魔法剑', shield: '星盾', wizardhat: '魔法帽', potion: '药水',
      chest: '宝箱', key: '金钥匙', spellbook: '魔法书', crown: '王冠',
      crystal: '水晶', bow: '长弓', helmet: '骑士盔', boots: '飞翼靴',
    } },
    { title: '数码基地', covers: {
      floppy: '软盘', cabinet: '街机', terminal: '终端', mouse: '鼠标',
      chip: '芯片', server: '服务器', padlock: '挂锁', antenna: '卫星天线',
      battery: '电池', usb: '闪存盘', bot: '电子伙伴', drone: '无人机',
    } },
    { title: '星际旅行', covers: {
      saturn: '土星', comet: '彗星', crescent: '弯月', astronaut: '宇航员',
      ufo: '飞碟', earth: '地球', capsule: '返回舱', alien: '外星人',
      satellite: '卫星', star: '金色星星', asteroid: '小行星', galaxy: '星系',
    } },
    { title: '霓虹街区', covers: {
      ramen: '拉面店', vending: '自动售货机', motel: '霓虹旅馆', busstop: '公交站',
      candystore: '糖果店', arcadehall: '游戏厅', hydrant: '消防栓', mailbox: '红邮筒',
      trafficlight: '红绿灯', foodtruck: '小餐车', skyscraper: '摩天楼', streetlamp: '路灯',
    } },
  ] },
  { name: '毛毡小铺', themes: [
    { title: '动物伙伴', covers: {
      panda: '大熊猫', tabby: '橘猫', corgi: '柯基', rabbit: '白兔',
      bear: '棕熊', squirrel: '松鼠', hedgehog: '刺猬', deer: '梅花鹿',
      koala: '考拉', penguin: '企鹅', raccoon: '浣熊', sheep: '绵羊',
    } },
    { title: '水果篮子', covers: {
      apple: '苹果', orange: '橙子', pear: '香梨', banana: '香蕉',
      watermelon: '西瓜', grapes: '葡萄', pineapple: '菠萝', plum: '李子',
      strawberry: '草莓', cherries: '樱桃', peach: '蜜桃', kiwi: '猕猴桃',
    } },
    { title: '飞鸟图鉴', covers: {
      owl: '猫头鹰', duck: '小黄鸭', parrot: '鹦鹉', flamingo: '火烈鸟',
      hummingbird: '蜂鸟', robin: '知更鸟', toucan: '巨嘴鸟', goose: '白鹅',
      puffin: '海鹦', peacock: '孔雀', cockatiel: '玄凤鹦鹉', jay: '蓝松鸦',
    } },
    { title: '午后烘焙', covers: {
      croissant: '可颂', donut: '甜甜圈', toast: '煎蛋吐司', cupcake: '纸杯蛋糕',
      waffle: '华夫饼', icecream: '冰淇淋', pancakes: '松饼', pretzel: '碱水结',
      macaron: '蓝莓马卡龙', jam: '果酱', pizza: '披萨', cookie: '曲奇',
    } },
  ] },
];
