/**
 * [INPUT]: 视频偏好、作品记录与本次制片指令。不访问存储和网络。
 * [OUTPUT]: 预设保存完整动作提示、短句与说明。六种新拍法相邻，保留原有首屏顺序。保存偏好与单次授权。重绘保留原始配置。
 * [POS]: 文章、电子书、音视频与设置页共用制片参数。BriefingVideoStyles 按次复用讲解预设。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type VideoAspectRatio = "9:16" | "3:4" | "16:9" | "1:1";
export type VideoQuality = "720p" | "1080p";

export type ProductionMode = "studio" | "custom" | "preview";
export const DEFAULT_PRODUCTION_MODE: ProductionMode = "custom";
export type Exploration = "auto" | "bold" | "faithful";
export type ResearchMode = "off" | "auto" | "deep";
export type VideoAction =
  | { mode: "create"; researchMode: ResearchMode; researchQuery: string; useSourceImages?: boolean }
  | { mode: "refine"; sourceJobId: string; refineInstruction: string }
  | { mode: "restyle"; sourceJobId: string; creativeHint?: string }
  | { mode: "manuscript"; sourceJobId: string }
  | { mode: "reshoot"; sourceJobId: string; sceneIndex: number; refineInstruction: string }
  | { mode: "reframe"; sourceJobId: string; aspectRatio: VideoAspectRatio };
export type VideoEditHandler = (prompt: string, label: string, action?: VideoAction) => void;

export const PRODUCTION_MODES = [
  { id: "custom", label: "自由定制", hint: "为每条视频单独设计动效，耗时较长" },
  { id: "studio", label: "精品快制", hint: "本机合成，按内容编排图解与素材" },
  { id: "preview", label: "快速预览", hint: "低清样片，跳过插画和视觉审稿" },
] as const;

export const EXPLORATION_MODES = [
  { id: "auto", label: "自动" },
  { id: "bold", label: "大胆实验" },
  { id: "faithful", label: "忠实原文" },
] as const;

export const VIDEO_LANGUAGES = [
  { id: "zh", label: "中文", legacy: "Chinese" },
  { id: "en", label: "英语", legacy: "English" },
  { id: "ja", label: "日语", legacy: "日本語" },
  { id: "ko", label: "韩语", legacy: "한국어" },
  { id: "fr", label: "法语", legacy: "Français" },
  { id: "es", label: "西班牙语", legacy: "Español" },
  { id: "de", label: "德语", legacy: "Deutsch" },
  { id: "it", label: "意大利语", legacy: "Italiano" },
  { id: "pt", label: "葡萄牙语", legacy: "Português" },
] as const;
export type VideoLanguage = typeof VIDEO_LANGUAGES[number]["id"];

export function videoLanguages(primary: unknown, secondary: unknown) {
  const id = (value: unknown) => {
    if (typeof value !== "string") return undefined;
    const code = value.trim().toLowerCase();
    return VIDEO_LANGUAGES.find((lang) =>
      code === lang.id || code === lang.label || code === lang.legacy.toLowerCase()
    )?.id;
  };
  const primaryLang = id(primary) ?? "zh";
  let secondaryLang = id(secondary) ?? "en";
  if (secondaryLang === primaryLang) secondaryLang = primaryLang === "zh" ? "en" : "zh";
  return { primaryLang, secondaryLang };
}

export interface VideoGenOptions {
  productionMode: ProductionMode;
  exploration: Exploration;
  aspectRatio: VideoAspectRatio;
  quality: VideoQuality;
  fps: 24 | 30;
  durationSec: number;
  enableTts: boolean;
  showSubtitles: boolean;
  bilingualSubtitles: boolean;
  primaryLang: VideoLanguage;
  secondaryLang: VideoLanguage;
  creativeHint: string;
  enableKeyArt?: boolean;
  enableVlmCritique?: boolean;
  providerId?: string;
  model?: string;
}

export interface AiVideoArtifactData {
  id: string;
  title: string;
  archetype: string;
  colorMood?: string;
  layoutMetaphor?: string;
  mp4Path: string;
  mp4Url: string;
  posterPath?: string;
  posterUrl?: string;
  stageHtmlPath?: string;
  productionMode?: ProductionMode;
  primaryLang?: string;
  secondaryLang?: string;
  kitPath?: string;
  scenes?: string[];
  timingsMs?: Record<string, number>;
  aspectRatio: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
  bilingual: boolean;
  provider?: string;
  model?: string;
  elapsedMs?: number;
  warning?: string | null;
  prompt?: string;
}

export const VIDEO_ASPECT_RATIOS: ReadonlyArray<{
  id: VideoAspectRatio;
  label: string;
  hint: string;
}> = [
  { id: "9:16", label: "9:16 竖屏", hint: "小红书 / 视频号" },
  { id: "3:4", label: "3:4 竖卡", hint: "小红书图文流" },
  { id: "16:9", label: "16:9 横屏", hint: "大屏 / B站 / YT" },
  { id: "1:1", label: "1:1 方形", hint: "微信朋友圈 / 即刻" },
];

export const VIDEO_DURATION_PRESETS: ReadonlyArray<{
  sec: number;
  label: string;
}> = [
  { sec: 0, label: "智能时长" },
  { sec: 30, label: "30s 速览" },
  { sec: 45, label: "45s 精讲" },
  { sec: 75, label: "75s 深度" },
];

export const VIDEO_CREATIVE_STYLES: ReadonlyArray<{
  id: string;
  label: string;
  summary: string;
  desc: string;
}> = [
  { id: "auto", label: "自动匹配", summary: "按原文自动选风格", desc: "交给模型从原文里找画面，自由选择表现手法。" },
  {
    id: "黏土片场｜把摄影机放到黏土主角眼睛的高度，想象自己真的站在故事里。开场从一件正在用力做事的实物旁边拍，让它大到超出画面。用有厚度的前景掠过镜头，侧后方擦亮指纹和手捏的接缝，暖色主光、冷色暗部、牢固的接触阴影。沿原文里一次尝试跟拍，遇到阻力时重量压进材料，等它留下痕迹才把视线交给下一件东西。让多个句子共用一座有纵深的布景。关键时刻出人意料地退远或换角度，才看清主角一直置身什么环境。多数时候让动作铺满镜头，短数字可留在故事中的实物上，给读数足够时间。",
    label: "黏土片场",
    summary: "贴近主角 · 场景联动",
    desc: "与主角一般高，穿过布景，跟住动作。",
  },
  {
    id: "透明剖面｜拍一件能从外部进入内部的实体。先用不透明外壳交代外形和尺度，沿事件发生的位置切开一小段，让有厚度的透明材质露出切边高光和内部投影。让深处的关键对象保持实色和清晰轮廓，沿着它的运动逐步揭开遮挡。需要比较时，将同一位置的层片沿一根轴拉开再装回，保留彼此对应关系。光线和观察方向保持连贯，最后回到外部看结果。用材质和遮挡引导视线，少用界面线框。",
    label: "透明剖面",
    summary: "打开外壳 · 观察内层",
    desc: "打开外壳，追踪藏在里面的变化，再看整体。",
  },
  {
    id: "毛毡定格｜用针毡羊毛搭起一处真实可触的微缩空间。选原文里能贯穿全片的东西，给它有分量的体积、细小毛边和能辨认的轮廓。近拍时用低侧光照出绒毛和压实的接缝，远看仍是一整块清楚的颜色。把一次关键变化拍成线头被牵动、纤维绷紧、散开或重新毡合的连续动作。保留动作造成的痕迹。逐格调整物件的姿态，视线沿纤维去到下一处，让远景交代它对周围的影响。",
    label: "毛毡定格",
    summary: "纤维成形 · 牵线聚散",
    desc: "让绒线抽离、打结、聚成形，拍出变化的来路。",
  },
  {
    id: "逐格手绘｜画一部原创的赛璐璐短片。先把文章里的一次矛盾演成小小的无声戏，让一个有个性、有目标的主体经历尝试、误判或发现。动作有蓄势、出力、停顿和余势，角色神情或物体轮廓在关键姿势上就能让人读懂发生了什么。用干净手绘轮廓、平涂色块和清楚的两档阴影，把表演放进有纵深的手绘背景。大胆使用近到越出画框的特写和包含环境的远景。动作过门时接到新的角度，沿用先前的方向和光线。事实和读数保持准确，让动作承担叙事。",
    label: "逐格手绘",
    summary: "手绘表情 · 姿势变化",
    desc: "让轮廓、表情和动作的余势讲完一段小故事。",
  },
  {
    id: "像素漫游｜把原文变成一片能亲自走进去的原创像素世界。挑一个有独特剪影和动作习惯的小角色，让观众跟随它的一次尝试，走、跑、碰撞、遇阻，再发现解决办法或代价。用少数明快颜色和有明暗的像素块塑造体积。近景遮挡，远处缓慢移动。机位跟随角色的行动，在它前方留出空间，等它通过关口再揭示新的环境。给重要物体清楚的姿态变化和落地回弹。数字靠近改变的对象，用高分辨率正常字体。让关卡本身解释原因，避免菜单、血条、积分榜和逐屏标题。",
    label: "像素漫游",
    summary: "横向跟拍 · 像素场景",
    desc: "跟着一个小角色穿过连成一片的像素世界。",
  },
  {
    id: "棚拍光影｜像拍一支克制的静物短片。用一组有辨识度的日常物件承载故事，放进有纵深和接触阴影的真实空间。让一束受遮光板控制的侧光扫过物件边缘，借反射、投影或透射揭开肉眼原先看不清的关系。物体移动或转动时，亮斑和影子必须随表面和光源一起变化。让明暗有层次，暗部仍可辨形。动作到关键处才切换远近或焦点，留下一个清楚的结果。让物件占满镜头，少量文字留在安静处。",
    label: "棚拍光影",
    summary: "静物表演 · 明暗揭示",
    desc: "让光掠过表面，用投影、反射和轮廓揭开线索。",
  },
  {
    id: "木偶剧场｜用削出刀面的彩绘木头搭一出逐格拍摄的偶戏。把原文中最受影响的对象做成有独特姿态的木偶。给它一处磨掉漆的边角，转身后还能认出。让它为一件具体的事费劲。身体是硬的，发力从有支撑的部位沿木销关节一节节传出去，末端慢半拍追上。跟到接触处，看木纹随转动改变朝向、影子合在一起。退远一点，让它努力的结果出乎意料又合乎原文。用停顿和姿势演戏。",
    label: "木偶剧场",
    summary: "关节带动 · 重心交接",
    desc: "看一只木偶如何借力，失衡，再站稳。",
  },
  {
    id: "弹性卡通｜画一支大胆的原创赛璐璐动画。用饱满剪影、富于粗细的轮廓、亮色块和硬边投影赋予原文里的东西鲜活脾气。设计一次能说明问题的受力表演。先往反方向蓄势，沿弧线窜出，接触时沿受力方向压扁、两侧鼓起，离开时拉长，体量看起来守恒。大形先刹住，边角晚半拍甩过头再收住。用两三个完全不同的漂亮姿势让人记住变化。夸张放在表演上，证据与数值保持准确。",
    label: "弹性卡通",
    summary: "蓄势变形 · 余劲回弹",
    desc: "从压扁、拉长到回弹，让一次受力有分量。",
  },
  {
    id: "刺绣定格｜拍一部会拆线的微距定格短片。靛蓝布面倾斜铺到画外，琥珀、牙白与青绿的粗丝在侧光下隆起。跟住一枚银针钻出布面的瞬间，让前景一股绷紧的线甩过镜头。针脚一排追一排爬过物体表面，弧形的走线把它撑出体积。原文的关键变化发生时，亲眼看旧轮廓一段段抽走、同一束线又在别处绣出新形。让抽紧的力量牵动整片布和相邻事物。用局部与全景的交替揭示联系。读到数据时，手上的活仍在继续。",
    label: "刺绣定格",
    summary: "落针成形 · 抽线改写",
    desc: "一针针绣出变化，拆线后还能看到针孔。",
  },
  {
    id: "低多边形｜把故事建成一片可穿行的低多边形世界。用少而准的平面切出有特征的三维轮廓，给每个朝向不同的面一块干净的明暗，固定太阳方向。贴着主角表面掠过一处棱线，侧移绕开前景，越过边缘才看清下方正在发生的变化。让物体自己转动、受力或重新组合。近面挡住远面，亮暗随面转动，投影落到相邻结构上。远景用空气色拉开距离。让运动带出空间里的因果。",
    label: "低多边形",
    summary: "掠地飞行 · 切面转光",
    desc: "从近处的几何切面飞进有纵深的立体世界。",
  },
  {
    id: "针幕浮雕｜在明亮的象牙白针幕上拍一部近距离的浮雕动画。开场几枚抛光黄铜针顶到镜头前，镜头擦着针尖穿行，才看清它们托起了谁。让大片白面被顶成高低不同的实心曲面，深蓝长影随起伏流动，斜光像浪头越过轮廓。看得见针杆的侧面、密合的亮针帽和相互遮住的投影。针沿深度进退，一个形体走过，身后的一整片痕迹回落，牵出下一件事。用光影大块翻转来演出关键变化。拉远也能读到有分量的形状。",
    label: "针幕浮雕",
    summary: "压出轮廓 · 斜光塑形",
    desc: "一块针幕随压力起伏，长短针影照出立体变化。",
  },
  {
    id: "撕纸拼贴｜像俯拍一支手工剪贴的编辑短片。剪出原文中有辨识度的实物轮廓，构成一幅延伸到画外的大胆拼贴。粗网点、印刷色块、断纤维白边在很近处才显露。让一件东西卡住纸面，真的沿受力处撕出不断扩大的裂口，卷边投影扫过下面早已在运动的世界。让被撕走的半边在别处重新接上，拼出原先看不到的联系。画面靠遮掩与揭露推进，避免排成整齐的版面。",
    label: "撕纸拼贴",
    summary: "撕开遮挡 · 拼出线索",
    desc: "顺着一道撕口，发现表层下面的另一件事。",
  },
  {
    id: "连拍叠影｜像拍一支大胆的运动摄影短片。暖白底、深酒红的实物和半透明朱砂色的过去，最亮的柠黄只给此刻。让主角从近得看不全的地方冲出来，贴着它走。突然锁住摄影机，让等时曝光的连续身影一道道留在原地，占满长边。间距与转向让人读懂动作。下一段从叠影中的一次姿态重新出发，给出第二次不同的运动，观众可以对照着看。让轨迹本身成为证据，讲数据时保留运动主体和参照。标注写一次，示意与实测分清。",
    label: "连拍叠影",
    summary: "动作分解 · 叠影定格",
    desc: "把同一动作的几个瞬间留在原处，读出速度与转向。",
  },
  {
    id: "错位摄影｜在明亮的象牙白摄影棚里拍一场借位魔术。用饱和的橙红和孔雀蓝，柔和但方向分明的投影。主角紧贴镜头，近处道具大到画外。开场两个相隔很远的物体严丝合缝，看成了一件。摄影机从一边滑到另一边，让眼前的道具飞快擦过去，露出远处仍在活动的另一半。抓住穿帮的一刹那。接下来绕到侧面，跟着其中一件穿过原来的位置，再一次对上，观众才看清缘由。每次转折让前后景的关系真的发生变化。直接在布景里看证据，少量大字在画面平面上保持清楚。",
    label: "错位摄影",
    summary: "借位错觉 · 移步揭晓",
    desc: "侧移一步，让原本严丝合缝的两件东西分开。",
  },
  {
    id: "立体书｜拍一部会动的立体书。机位放在纸面上，远处一排薄薄的纸边随着书页打开站成有纵深的实景，纸景一直伸出画框。让主角钻过一处会动的纸机关，拉动连杆，挡住天光，改变后面的故事。跟到背面，看清插舌、折痕和相互咬合的机关，再从一处镂空探出去。用不同景别看同一件事。读数印在停稳的物体上，文字留给需要比较的区别。避免正对摊开的书作左右分栏，直到片尾才拉远让人发现世界藏在书里。",
    label: "立体书",
    summary: "折页立起 · 机关展开",
    desc: "牵动纸舌，折起一座能运转的纸上世界。",
  },
  {
    id: "破格漫画｜拍一部会动的彩色漫画。用浓黑的笔锋、套色网点、大块明暗和紧张的斜线构图画出具体人物或物件。先用占满画面的一个姿势抓住目光。让主角发力前压低重心，动作最紧时把瞬间切成几道窄格，各格画同一动作的不同阶段或视角。到转折，让一件东西真的撞破格线，带着惯性闯进下一场全幅画面，让观众看见它造成的后果。跨格保留运动方向，偶尔停在表现力最强的一笔。字少而准，数字跟着当下的对象，读完再切。",
    label: "破格漫画",
    summary: "动作分格 · 冲出画框",
    desc: "让动作冲破画格，让格子的大小决定节奏。",
  },
  {
    id: "第一视角｜像把小摄影机装在一件即将经历变化的东西上。挑文章最有戏的一段路，从一个逼近的障碍开场。摄影机亲自穿过一个几乎擦到镜头的窄口，转身，抵达另一处开阔空间。想好脚下的材质、沿途标志和擦身而过的同伴，靠近时它们真的变大、越出画框，远处随视线改变方向。追求身体的惯性、刹住时的晃动与安静。直接看世界，去掉座舱边框、操作台和悬浮信息窗。关键时刻跳出主观镜头，让观众认出刚才的自己。画面读数只在动作停稳时出现。",
    label: "第一视角",
    summary: "亲历现场 · 转身发现",
    desc: "借主角的眼睛前行，亲自遇到转折和阻力。",
  },
  {
    id: "轴测街区｜设计一座密密生长到画面四边以外的轴测城市。让一位小居民带路，镜头贴着它经过的街角追到屋顶、楼道和地下，沿相同的三组平行轴保持方向。上方屋顶被一只吊钩提起，观众才发现这些人如何分工、哪里挤了起来。车轮碾过、窗户打开、同伴接手，远处稍迟才连锁响应。让一个重要的路口先后以局部特写和俯瞰全城的全景出现。观众可以从零件追到全局。读数落在建筑物外墙或地面，留够停稳时间，画外不设专门的标题区。",
    label: "轴测街区",
    summary: "沿街交接 · 屋顶揭开",
    desc: "俯看同一座街区，沿街追到变化发生的地方。",
  },
  {
    id: "湿油彩｜在透光玻璃上用湿油彩逐帧作画。选一位轮廓鲜明的主角，让观众先看见它用力。大块亮色与冷暗面撑起整个环境，刷痕顺着形体弯曲。转折时让一笔厚色挤走旧颜色，留下一道透光的刮痕。这笔颜色在下一场长成观众能指认的新物体。湿色推移带着故事走，关键处让轮廓停稳。用少量可复用的笔触表现肌理，把细节集中在动作发生处。读数清楚，少放牌子。",
    label: "湿油彩",
    summary: "推开湿色 · 留下笔迹",
    desc: "用上一幕的颜料推开下一幕，留住动作的痕迹。",
  },
  {
    id: "黑白默剧｜拍一段原创黑白默片的追逐喜剧。主角亲自闯入文章描写的机制，第一镜已经在狼狈地追、躲或搬东西。让它真的穿过画面，闯入下一个空间，抓住一端却被另外一端拖走。跟拍脚步和身体的重心，再切一个出乎意料的全景，让观众比主角早半拍看见即将发生的事。用银灰逆光、黑色剪影和长影子讲清力量的方向。数据可以随道具停住，数字出现时仍能看清角色的反应。舞台全部留给事件，去掉演示屏、讲解员和固定的黑板。让一个小动作引发最后的笑点。",
    label: "黑白默剧",
    summary: "黑白喜剧 · 道具出错",
    desc: "跟着笨拙的主角试错，用道具和停顿揭开原因。",
  },
  {
    id: "风动雕塑｜在一间有阳光的高挑展厅里，用一件会呼吸的活动雕塑讲原文。让一片有鲜明轮廓的彩色薄金属从镜前掠过，顺着它的钢丝看到一个支点、一根悬臂和另一端垂下的小世界。吊线绷紧，接头连着。每片零件的形状由文章里的具体事物决定。给它一阵风，让近处的部件先转过来，远处落后一拍，影子在墙上合成新的形象。让冲突、阻力、平衡和转折发生在同一件实物上。用动作解释关系，别把文字挂上天平。只把可验证的数字留在对象附近，别虚构配重比例。",
    label: "风动雕塑",
    summary: "悬臂摇摆 · 找回平衡",
    desc: "轻碰悬臂，看一处变化怎样传到另一端。",
  },
  {
    id: "图形接力｜让一次具体的动作走遍整部片。用原文的物件做原创几何动画，挑一件带有独特缺口、印记或形状的主角。它划过画面，沿运动方向切进另一处，变成另一件有相同轮廓的实物。前一拍的力还在，后一件东西立刻被改变。换一换镜头的远近，让一个小小的局部突然充满画框，下一拍显露它在另一处的用途。让观众看出事物间的联系，留出一刻安静来理解差别。整块专色、强剪影和大胆留白就够了。数字落在运动中的对象旁，在需要看的时刻停稳。避开重复的标题栏和图表页。",
    label: "图形接力",
    summary: "形状相接 · 动作延续",
    desc: "让形状和动作跨镜头接上，在切换时发现联系。",
  },
  {
    id: "折光电影｜选一件能穿过故事的实物，给它一处独特的反光或亮点。开场离得极近，让观众先从曲面上的倒影看见将要发生的事。镜头绕到侧面，倒影随曲率滑动，露出空间里的真实主体。抓住原文中从不同位置看会得到不同理解的一刻，借同一个轮廓切进另一方的视角。让近处遮挡、远景视差、失焦和高光交接自然发生。回来时，原来的亮点已经有了新含义。",
    label: "折光电影",
    summary: "穿过反射 · 切换视角",
    desc: "从一个小小的倒影进入现场，回头再看它。",
  },
  {
    id: "双色铜版｜用纸色留光，第一色以贴着表面转折的排线刻出实物和阴影。让镜头贴着一道刀痕飞行，刻线分开后，从缝中看见另一个尺度。第二色只给改变事情走向的那股力量。让它沿真实来路推进，被前景截断，从另一侧露出。让两版短暂错开又对准，此刻观众刚好看懂原文里被忽略的联系。纹理跟着物体转动，远景合成整块明暗。",
    label: "双色铜版",
    summary: "刻线转动 · 套印显影",
    desc: "把对象刻进纸里，让第二版油墨揭开隐藏的关系。",
  },
  {
    id: "跟随长镜｜先用原文中的几样实物排出一条能走通的路径。让摄影机从主角身后起跑，沿曲线路径绕过遮挡，贴近一次碰撞，从它带出的另一个物体身边穿过去。换主角时让两者同框，观众看得到谁接住了谁。近处几乎擦到镜头，远处地标始终给出方位。最后回望，走过的路恰好让人看懂前因后果。不要沿直线平移浏览一排展板。",
    label: "跟随长镜",
    summary: "贴身跟拍 · 接力换位",
    desc: "穿过同一个空间，途中把视线交给下一个对象。",
  },
  {
    id: "层叠纸景｜把真实情境搭在一座纸雕剧场里。近处一张纸的镂空正好框住远处动作。摄影机斜着穿过这道窄口，纸边掠过眼前，刚才的阴影成了下一层实物。让前后层以不同速度错开，动处露出切口的厚度、投影的软硬和纸面的微小折痕。找出原文里被遮住的关系，靠一次开合揭开它。整片保留同一处空间，别把纸铺成底纹。",
    label: "层叠纸景",
    summary: "穿过纸洞 · 深浅错落",
    desc: "沿着剪开的轮廓钻进景深，看一层动作如何带动下一层。",
  },
  {
    id: "丝网套印｜把原文中两股互相影响的力量分到两张独立网版上。镜头从几粒透亮的墨点起步。刮板压过，第一层长出连续形体，另一层从不同方向跟上。让两层图形各自运动，一段交叠的轨迹显出第三色，把关系变得可见。套准时，分开的部分刚好合成一件会行动的东西。跟着它离开画面，留下未干的墨迹。避免逐句盖章或一张张静态海报。",
    label: "丝网套印",
    summary: "油墨叠色 · 关系浮现",
    desc: "让两股力量沿不同路径落版，交叠出意外的第三色。",
  },
  {
    id: "粒子造物｜从一个有清楚轮廓的实体出发。贴近一处正在变化的细节，才看出它由无数小颗粒组成。让真实的力或信息传播从一端传到另一端，颗粒沿不同弯路散开、受阻、聚成原文能支持的结果。让一粒不同色的颗粒引路。侧移看清前后层，前景落焦，远处汇成连续的面。抓住聚合瞬间，交还给有重量的实物。避免星空背景、满屏烟花和粒子拼标题。",
    label: "粒子造物",
    summary: "聚成实体 · 逐粒拆开",
    desc: "跟住一颗微粒，看它和同伴合起来能做什么。",
  },
  {
    id: "黏土定格｜把原文里的对象做成有手作痕迹的哑光黏土实物，近距离拍摄同一座微缩片场。侧向柔光擦过指纹、圆钝边缘与贴地投影。用几种大胆配色分清角色。主角受力时压扁、鼓起、分裂或留下凹痕，让变化的原因看得见。姿势可以每秒更新十二次，镜头和字幕仍流畅。用物体变形衔接下一场，让结论在动作完成处读清。",
    label: "黏土定格",
    summary: "手作微缩 · 桌面小戏",
    desc: "捏、压、拉、拆，把抽象变化拍成有重量的桌面小戏。",
  },
  {
    id: "微缩机关｜像拍一座真正能运转的桌面机械装置。把原文最关键的一段因果做成看得见的传动，给输入、约束和结果各找合适的实物。用拉丝金属、染色木料、磨损的边缘和投影交代大小。跟着力或物件走，先看接触，再看延迟、阻滞与释放，动作遵守接触和重力。改变一个条件，让观众能对照前后结果。镜头可贴近接触点，再退到全景看它怎样影响整座装置。只保留真正参与传动的部件。",
    label: "微缩机关",
    summary: "部件传动 · 接力因果",
    desc: "跟着一次传动，看哪里受阻、哪里改变了结果。",
  },
  {
    id: "流场追踪｜把原文中的一个过程化成占满画面的流场示意。先认出一条与众不同的示踪线，贴着它穿过收窄、分岔或汇流处，再拉远看到整体结构，最后找回它。深色空间里用细密而有方向的短尾迹塑形，近疏远密，亮点只给关键对象。粒子必须沿有意义的路径运动，离开数据的部分标示为示意。只用原文支持的比例和单位，数字在变化处短暂停稳，别把背景做成仪表盘。",
    label: "流场追踪",
    summary: "深空示踪 · 系统流向",
    desc: "从一条可追踪的路径拉远，看到分流、汇聚和整个系统。",
  },
  {
    id: "微距穿行｜把镜头缩到原文中一件具体事物的尺度，置身事件内部。微距开场，轮廓越过画框，侧光掠过有厚度的表面。找一处缝隙、边缘或交接点，跟着动作穿进去，近物从镜头前掠过，远处仍有空间。让几句讲解发生在同一个立体场景里。到关键比较，始终看得见刚才的主角，后撤或绕行才发现它和周围的数量、距离或层次关系。把数字与条件短暂标在真实变化处，留下整幅画面给事件，避开左右分栏、仪表盘和横移展板。",
    label: "微距穿行",
    summary: "细节潜入 · 远景揭示",
    desc: "从一个细节内部出发，退到远景才看清它在整个系统中的位置。",
  },
  {
    id: "背光沙画｜把故事放在一张下方透光的玻璃上。细沙铺厚变黑，薄处透出暖光，指腹扫过的沟槽留着微粒和积沙的边。让一处轮廓经推、抹、添、漏长成下一处，原来的痕迹仍能认出。选一个物件作为记忆，反复找到它，结尾让人看出什么消失了、什么留下来。关键时刻用被擦开的空白说话。少用浮字和边框，局部沙粒随力移动，别让满屏噪点替代表演。",
    label: "背光沙画",
    summary: "推沙成形 · 擦亮留痕",
    desc: "推沙成形、擦亮留痕，适合讲历史、地貌和记忆。",
  },
  {
    id: "水墨长卷｜在同一幅宣纸手卷里移步换景。挑一个出自原文的具体事物，用有起收、干湿和飞白的笔势画活它。跟着一笔的去向穿过几句旁白，近看墨边洇开，退远才看清它构成了什么。让前景遮挡或留白带出下一处景物。淡墨分远近，焦墨交代轮廓，只给关键变化一笔朱色。重要数字随事件落在画中干净处，保留比较条件，避免固定左右分栏。",
    label: "水墨长卷",
    summary: "宣纸移步 · 留白朱砂",
    desc: "跟着一笔墨走，浓淡、飞白和留白交代空间与时间。",
  },
  {
    id: "彩绘皮影｜把原文里的角色或力量化成有辨识度的原创镂空彩皮剪影。暖灯照亮绢幕，透色的薄皮叠合变深，铆接关节依次牵动。把一个抽象关系演成推拉、阻挡、交接或让路的动作，给反应留一拍。借近处影子放大遮幕完成换景，转到下一幕仍能认出主角。正文数字放在幕面明净处，装饰纹样不能代替表演。",
    label: "彩绘皮影",
    summary: "镂空剪影 · 灯影因果",
    desc: "借彩皮、灯影和关节动作演出冲突与因果。",
  },
  {
    id: "Douyin/TikTok Viral Explainer: 0-2.5s pattern-interrupt Cold Open, high-contrast 3-color kinetic captions (white + canary-yellow highlightPhrase + black rounded stroke), Smiley Sans display, 9:16 golden safe-zone, 2.5s micro-cut cadence, punch/crashZoom camera, finish=viral, font=condensed",
    label: "抖音/TikTok 爆款",
    summary: "强钩子 · 三色高亮字",
    desc: "黄金 3 秒反常识钩子、三色高亮粗字与伪多机位急推卡点",
  },
  {
    id: "王牌综艺感大后期（Variety Show）: bold bouncy 花字 captions with thick rounded black outline and canary-yellow keyword pops, playful tilted reaction OS sticker design.badge (e.g. 反直觉!/真相了), pseudo multi-cam punch-in jump-cuts, boing/ding/shutter comedic SFX timing, finish=variety, font=condensed, camera=punch",
    label: "王牌综艺感",
    summary: "弹跳花字 · 吐槽贴纸",
    desc: "厚描边弹跳花字、OS 吐槽贴纸、伪多机位跳切与踩点音效",
  },
  {
    id: "BBC Horizon & Planet Earth grammar: Macro probe lens to 70mm IMAX scale shift, Chiaroscuro rim lighting, physical metaphor for invisible mechanisms, measured authoritative cadence, graphic match-cuts, finish=imax",
    label: "BBC 科学奇观",
    summary: "物理隐喻 · 宏观尺度",
    desc: "微观探针到宏大尺度切换，用物理隐喻视觉化无形机制",
  },
  {
    id: "Higgsfield DoP Cinema Stack: 35mm Kodak Vision3 500T halation & fine silver grain, 2x Vintage Anamorphic streak flare, f/1.4 shallow isolation, Dolly-In & Crash-Zoom speed-ramp emphasis, moody low-key negative fill, finish=anamorphic",
    label: "Higgsfield 电影感",
    summary: "35mm 胶片 · 推轨急推",
    desc: "35mm 胶片卤化、变形宽银幕光斑与推轨急推张力",
  },
  {
    id: "Apple Keynote & Industrial Film: Macro tactile studio lighting on obsidian ground, razor-sharp specular rim, Robot-Arm precision speed-ramp, Hero metric counter reveal, Swiss minimal typography, finish=imax",
    label: "Apple 极致广告",
    summary: "工业微距 · 极简数字",
    desc: "工业微距光影、机械臂精准变速与高对比核心数据揭示",
  },
  {
    id: "BBC Adam Curtis Archival Montage: Kuleshov associative juxtaposition, documentary stills & B-roll footage, stark monospace/editorial kinetic slates, deadpan systemic thesis reveal, hypnotic pulse, finish=film35",
    label: "BBC 档案蒙太奇",
    summary: "档案拼贴 · 冷峻字卡",
    desc: "库里肖夫档案拼贴、冷峻字卡与抽丝剥茧的系统真相",
  },
  {
    id: "Vox & NYT Visual Investigation: Warm tactile newsprint paper grain, spatial mechanism breakdown, voice-synced kinetic trend/bar charts, spotlight document callouts, crisp micro-editing, finish=paper, font=wenkai",
    label: "Vox 调查图解",
    summary: "暖纸画报 · 动态图表",
    desc: "暖纸调查画报、声画咬合动态图表与聚光灯标注",
  },
  {
    id: "Denis Villeneuve & Nolan Brutalist Scale: 70mm Grand Format deep space, monolithic architectural geometry, desert-amber & slate-cyan color script, inexorable slow Dolly-In & Dolly-Zoom, sub-bass tension, finish=imax",
    label: "维伦纽瓦史诗",
    summary: "巨物空间 · 史诗慢推",
    desc: "70mm 巨物空间构图、极简几何张力与史诗慢推",
  },
  {
    id: "Wes Anderson Symmetrical Tableau: Dead-center orthographic symmetry, flat stage planes, whip-pan lateral cuts, pastel-ochre & crimson color script, serif chapter slates, camera=whipPan, finish=paper, font=serif",
    label: "韦斯安德森对称",
    summary: "中心对称 · 复古撞色",
    desc: "绝对中心对称、平面舞台景深、横摇急切与复古撞色",
  },
  {
    id: "Risograph Double-Ink Print: Warm cotton paper, expressive stick-figure acting, indigo & vermilion overprint, generous negative space, shape-match cuts, finish=paper, font=wenkai",
    label: "纸上孔版火柴人",
    summary: "双色套印 · 火柴人戏",
    desc: "双色孔版套印、灵动火柴人表演与留白形状接剪",
  },
];

/** Extracts a concise public topic keyword hint (2–6 tokens) from a title for 1-click research input. */
export function extractPublicTopicHint(rawTitle?: string): string {
  if (!rawTitle) return "";
  const cleaned = rawTitle
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[《》「」『』【】[\]()（）"“”'‘’|｜·—–:;：；,，。!?！？/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const words = cleaned.split(" ").filter((w) => w.length >= 2);
  if (words.length <= 1) return cleaned.slice(0, 24).trim();
  return words.slice(0, 5).join(" ").slice(0, 40).trim();
}

export function isPresetVideoStyle(hint: string): boolean {
  const clean = hint.trim();
  return !clean || clean === "auto" || VIDEO_CREATIVE_STYLES.some((s) => s.id === clean);
}

export function videoStyleLabel(hint: string): string {
  const clean = hint.trim();
  if (!clean || clean === "auto") return "自动匹配";
  const matched = VIDEO_CREATIVE_STYLES.find((s) => s.id === clean);
  return matched ? matched.label : "自定义风格";
}

export function videoOptionsToSubcastPatch(options: VideoGenOptions): Record<string, unknown> {
  return {
    videoAspectRatio: options.aspectRatio,
    videoQuality: options.quality,
    videoProductionMode: options.productionMode,
    videoExploration: options.exploration,
    videoPrimaryLang: options.primaryLang,
    videoSecondaryLang: options.secondaryLang,
    videoFps: options.fps,
    videoDurationSec: options.durationSec,
    videoEnableTts: options.enableTts,
    videoShowSubtitles: options.showSubtitles,
    videoBilingualSubtitles: options.bilingualSubtitles,
    videoCreativeStyle: options.creativeHint.trim() || "auto",
    videoEnableKeyArt: options.enableKeyArt ?? true,
    videoEnableVlmCritique: options.enableVlmCritique ?? true,
  };
}

export function readVideoDefaultsFromSettings(
  subcast?: Record<string, unknown> | null
): VideoGenOptions {
  const s = subcast ?? {};
  const rawRatio = typeof s.videoAspectRatio === "string" ? s.videoAspectRatio : "9:16";
  const aspectRatio: VideoAspectRatio =
    rawRatio === "3:4" || rawRatio === "16:9" || rawRatio === "1:1" ? rawRatio : "9:16";
  const quality: VideoQuality = s.videoQuality === "720p" ? "720p" : "1080p";
  const fps: 24 | 30 = s.videoFps === 30 ? 30 : 24;
  const durationSec =
    typeof s.videoDurationSec === "number" && Number.isFinite(s.videoDurationSec)
      ? s.videoDurationSec <= 0
        ? 0
        : Math.max(20, Math.min(120, Math.round(s.videoDurationSec)))
      : 0;
  const enableTts = typeof s.videoEnableTts === "boolean" ? s.videoEnableTts : true;
  const showSubtitles = typeof s.videoShowSubtitles === "boolean" ? s.videoShowSubtitles : true;
  const bilingualSubtitles =
    typeof s.videoBilingualSubtitles === "boolean" ? s.videoBilingualSubtitles : true;
  const creativeHint =
    typeof s.videoCreativeStyle === "string" && s.videoCreativeStyle.trim()
      ? s.videoCreativeStyle.trim()
      : "auto";
  const enableKeyArt = typeof s.videoEnableKeyArt === "boolean" ? s.videoEnableKeyArt : true;
  const enableVlmCritique =
    typeof s.videoEnableVlmCritique === "boolean" ? s.videoEnableVlmCritique : true;
  const providerId =
    typeof s.videoProvider === "string" && s.videoProvider.trim() ? s.videoProvider.trim() : undefined;
  const model =
    typeof s.videoModel === "string" && s.videoModel.trim() ? s.videoModel.trim() : undefined;

  return {
    productionMode: PRODUCTION_MODES.find(({ id }) => id === s.videoProductionMode)?.id ?? DEFAULT_PRODUCTION_MODE,
    exploration: s.videoExploration === "bold" || s.videoExploration === "faithful" ? s.videoExploration : "auto",
    aspectRatio,
    quality,
    fps,
    durationSec,
    enableTts,
    showSubtitles,
    bilingualSubtitles,
    ...videoLanguages(s.videoPrimaryLang, s.videoSecondaryLang),
    creativeHint,
    enableKeyArt,
    enableVlmCritique,
    providerId,
    model,
  };
}

export function serializeVideoArtifactBlock(data: AiVideoArtifactData): string {
  const json = JSON.stringify(data);
  const metaParts: string[] = [];
  if (data.archetype) metaParts.push(`创意结构：${data.archetype}`);
  if (data.layoutMetaphor) metaParts.push(`视觉隐喻：${data.layoutMetaphor}`);
  if (data.warning) metaParts.push(data.warning);
  const note = metaParts.length > 0 ? `\n\n${metaParts.join(" · ")}` : "";
  return `\`\`\`sip-video\n${json}\n\`\`\`${note}`;
}

export function parseVideoArtifactBlock(rawCode: string): AiVideoArtifactData | null {
  try {
    const parsed = JSON.parse(rawCode.trim()) as Partial<AiVideoArtifactData>;
    if (!parsed || typeof parsed !== "object" || !parsed.mp4Url) return null;
    return {
      id: String(parsed.id || `vid-${Date.now()}`),
      title: String(parsed.title || "AI 讲解视频"),
      archetype: String(parsed.archetype || "自由创意"),
      colorMood: typeof parsed.colorMood === "string" ? parsed.colorMood : undefined,
      layoutMetaphor: typeof parsed.layoutMetaphor === "string" ? parsed.layoutMetaphor : undefined,
      mp4Path: String(parsed.mp4Path || ""),
      mp4Url: String(parsed.mp4Url),
      posterPath: typeof parsed.posterPath === "string" ? parsed.posterPath : undefined,
      posterUrl: typeof parsed.posterUrl === "string" ? parsed.posterUrl : undefined,
      stageHtmlPath: typeof parsed.stageHtmlPath === "string" ? parsed.stageHtmlPath : undefined,
      productionMode: PRODUCTION_MODES.find((item) => item.id === parsed.productionMode)?.id,
      primaryLang: typeof parsed.primaryLang === "string" ? parsed.primaryLang : undefined,
      secondaryLang: typeof parsed.secondaryLang === "string" ? parsed.secondaryLang : undefined,
      kitPath: typeof parsed.kitPath === "string" ? parsed.kitPath : undefined,
      scenes: Array.isArray(parsed.scenes) && parsed.scenes.every((v) => typeof v === "string") ? parsed.scenes : undefined,
      timingsMs: readTimings(parsed.timingsMs),
      aspectRatio: String(parsed.aspectRatio || "9:16"),
      width: Number(parsed.width) || 720,
      height: Number(parsed.height) || 1280,
      fps: Number(parsed.fps) || 24,
      durationSec: Number(parsed.durationSec) || 30,
      hasAudio: Boolean(parsed.hasAudio),
      bilingual: Boolean(parsed.bilingual),
      provider: typeof parsed.provider === "string" ? parsed.provider : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
      elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : undefined,
      warning: typeof parsed.warning === "string" ? parsed.warning : null,
      prompt: typeof parsed.prompt === "string" ? parsed.prompt : undefined,
    };
  } catch {
    return null;
  }
}

export interface VideoIntent {
  mode: "none" | "direct";
  prompt: string;
}

export function detectVideoIntent(raw: string): VideoIntent {
  const text = raw.trim();
  if (!text) return { mode: "none", prompt: "" };
  const slashMatch = text.match(/^\/(?:video|视频|讲解视频|做视频)\s*([\s\S]*)$/i);
  if (slashMatch) {
    return {
      mode: "direct",
      prompt: (slashMatch[1] || "").trim() || "请把当前内容做成一个有创意、通俗易懂的讲解短视频",
    };
  }
  const directPatterns = [
    /^(?:帮我|请|给我)?(?:生成|制作|做|拍)(?:一个|一段|条)?(?:讲解|科普|解读|总结|图解)?视频/,
    /^(?:用视频|以视频形式)(?:讲|解释|总结|解读)/,
  ];
  if (directPatterns.some((re) => re.test(text))) {
    return { mode: "direct", prompt: text };
  }
  return { mode: "none", prompt: "" };
}

/**
 * Decides whether an assistant answer is rich enough to show a subtle "生成图解视频" suggestion chip.
 */
export function shouldSuggestVideoForAnswer(content: string): boolean {
  const clean = content.trim();
  if (clean.length < 120) return false;
  if (clean.includes("```sip-video")) return false;
  if (clean.startsWith("生图失败") || clean.startsWith("视频生成失败")) return false;
  const hasStructure =
    /(?:^|\n)(?:#{1,3}\s|[-*]\s|\d+\.\s)/.test(clean) ||
    /(?:核心|原理|步骤|对比|演进|原因|启示|结论|总结|机制|本质)/.test(clean);
  return hasStructure || clean.length >= 280;
}

export function formatVideoDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

// 搜索词只来自这次弹层提交。命令、改画幅和单镜重做不继承上一次的联网请求。
export function videoRunOptions(options: VideoGenOptions, action?: VideoAction) {
  const mode = action?.mode ?? "create";
  const create = action?.mode === "create" ? action : undefined;
  const enabled = create && create.researchMode !== "off";
  if (enabled && !create.researchQuery.trim()) throw new Error("请输入可公开的搜索关键词");
  const productionMode = mode === "create" ? options.productionMode :
    mode === "restyle" || mode === "refine" ? "custom" : "studio";
  return {
    ...options,
    creativeHint: action?.mode === "restyle" && action.creativeHint !== undefined
      ? action.creativeHint.trim() || "auto" : options.creativeHint,
    ...videoLanguages(options.primaryLang, options.secondaryLang),
    bilingualSubtitles: options.showSubtitles && options.bilingualSubtitles,
    productionMode,
    mode,
    researchMode: enabled ? create.researchMode : ("off" as const),
    researchQuery: enabled ? create.researchQuery.trim() : undefined,
    useSourceImages: create?.useSourceImages === true,
    aspectRatio: action?.mode === "reframe" ? action.aspectRatio : options.aspectRatio,
    sourceJobId: action && action.mode !== "create" ? action.sourceJobId : undefined,
    sceneIndex: action?.mode === "reshoot" ? action.sceneIndex : undefined,
    refineInstruction: action?.mode === "refine" || action?.mode === "reshoot" ? action.refineInstruction : undefined,
    enableKeyArt: productionMode !== "preview" && (options.enableKeyArt ?? true),
    enableVlmCritique: productionMode !== "preview" && (options.enableVlmCritique ?? true),
  };
}

const TIMING_LABELS = {
  prepare: "准备", director: "编导", production: "制作", stage: "动效", render: "渲染", review: "审片",
};

function readTimings(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const clean: Record<string, number> = {};
  for (const key of Object.keys(TIMING_LABELS)) {
    const ms = (raw as Record<string, unknown>)[key];
    if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) clean[key] = ms;
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function videoTimingSummary(video: AiVideoArtifactData) {
  return Object.entries(TIMING_LABELS).flatMap(([key, label]) => {
    const ms = video.timingsMs?.[key];
    return ms ? [label + " " + (ms / 1000).toFixed(1) + " 秒"] : [];
  }).join(" · ");
}
