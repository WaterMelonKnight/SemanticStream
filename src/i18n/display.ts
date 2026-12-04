import { currentLocale } from './index';

const CATEGORY_ZH: Readonly<Record<string, string>> = {
  person: '人', car: '汽车', bicycle: '自行车', motorcycle: '摩托车', bus: '公交车', truck: '卡车',
  cat: '猫', dog: '狗', bird: '鸟', bottle: '瓶子', chair: '椅子', cup: '杯子', laptop: '笔记本电脑',
  'cell phone': '手机', book: '书', clock: '时钟', vase: '花瓶', 'dining table': '餐桌', tv: '电视',
  backpack: '背包', handbag: '手提包', suitcase: '行李箱', bench: '长椅', 'potted plant': '盆栽',
  'traffic light': '交通灯', 'stop sign': '停止标志', 'fire hydrant': '消防栓', umbrella: '雨伞',
};
const EVENT_ZH: Readonly<Record<string, string>> = {
  OBJECT_APPEARED: '对象出现', OBJECT_MOVED: '对象移动', OBJECT_DISAPPEARED: '对象消失',
  OBJECT_REAPPEARED: '对象重新出现', OBJECT_STATIONARY: '对象静止',
  OBJECT_TEMPORARILY_LOST: '对象暂时丢失', OBJECT_EXPIRED: '对象过期',
  OBJECT_ENTERED_REGION: '对象进入区域', OBJECT_LEFT_REGION: '对象离开区域',
  OBJECT_ASSOCIATION_AMBIGUOUS: '对象关联不确定',
};
const STATE_ZH: Readonly<Record<string, string>> = {
  TENTATIVE: '暂定', CONFIRMED: '已确认', TEMPORARILY_LOST: '暂时丢失', EXPIRED: '过期',
};
const ACTION_ZH: Readonly<Record<string, string>> = {
  IGNORE: '忽略', WAIT: '等待', RETRIEVE: '检索', RESPOND: '回答', ESCALATE: '升级',
};
const REASON_ZH: Readonly<Record<string, string>> = {
  COOLDOWN: '冷却中', QUEUE_FULL: '队列已满', STALE: '已过期', DUPLICATE: '重复',
  BUDGET: '预算拒绝', DEADLINE: '截止时间', POLICY: '策略抑制', UNKNOWN: '未知',
};

export function categoryLabel(categoryName: string): string {
  if (currentLocale() !== 'zh-CN') return categoryName;
  return CATEGORY_ZH[categoryName.toLowerCase()] ?? categoryName;
}
export function eventLabel(eventType: string): string {
  return currentLocale() === 'zh-CN' ? EVENT_ZH[eventType] ?? eventType : eventType;
}
export function stateLabel(state: string): string {
  return currentLocale() === 'zh-CN' ? STATE_ZH[state.toUpperCase()] ?? state : state;
}
export function reasonLabel(reason: string): string {
  return currentLocale() === 'zh-CN' ? REASON_ZH[reason.toUpperCase()] ?? reason : reason;
}

export function actionLabel(action: string): string {
  return currentLocale() === 'zh-CN' ? ACTION_ZH[action] ?? action : action;
}
