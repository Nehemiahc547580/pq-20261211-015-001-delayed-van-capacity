export const occupations = {
  parcel: '快递员', rider: '配送员', driver: '司机',
};

export const places = [
  {id: 'grove', name: '榆桥园区', type: '流动车', note: '从园区南门进入，沿指示牌到集散棚。'},
  {id: 'river', name: '新汀中转站', type: '流动车', note: '在调度广场东侧签到。'},
  {id: 'hall', name: '白沙服务点', type: '固定点', note: '从一层服务厅入口进入。'},
];

const shift = (id, station, start, limit, group) => ({id, station, start, end: start + 30, limit, group});
export const slots = [
  shift('grove-a', 'grove', 450, 2, ['rider']),
  shift('grove-b', 'grove', 480, 1, ['parcel', 'rider']),
  shift('grove-c', 'grove', 510, 2, ['driver', 'parcel']),
  shift('grove-d', 'grove', 540, 3, ['driver', 'parcel', 'rider']),
  shift('river-a', 'river', 510, 1, ['driver']),
  shift('river-b', 'river', 540, 2, ['parcel', 'driver']),
  shift('river-c', 'river', 570, 2, ['parcel', 'rider']),
  shift('hall-a', 'hall', 480, 2, ['driver', 'parcel', 'rider']),
  shift('hall-b', 'hall', 510, 2, ['driver', 'parcel', 'rider']),
  shift('hall-c', 'hall', 540, 2, ['driver', 'parcel', 'rider']),
  shift('hall-d', 'hall', 570, 2, ['driver', 'parcel', 'rider']),
];

const adjustments = new Map();

export function findStation(id) {
  return places.find(object => object.id === id);
}

export function findSlot(id) {
  return slots.find(object => object.id === id);
}

const baseline = slots.map(item => ({...item}));

export function applyAdjust(plan) {
  const base = slots.find(object => object.id === plan.id);
  if (!base) throw new Error('没有此预约时段');
  if (!adjustments.has(plan.id)) adjustments.set(plan.id, {start: base.start, end: base.end, limit: base.limit});
  const current = adjustments.get(plan.id);
  current.adjustedAt = plan.at ?? current.adjustedAt ?? plan.start;
  Object.assign(base, {start: plan.start, end: plan.end, limit: plan.limit, adjusted: true});
  return base;
}

export function originalSlot(id) {
  return adjustments.get(id) ?? null;
}

export function resetTimetable() {
  for (const [id, origin] of adjustments) {
    const base = slots.find(object => object.id === id);
    Object.assign(base, origin, {adjusted: false});
  }
  adjustments.clear();
}

export function seedTimetable() {
  for (const item of baseline) {
    const base = slots.find(object => object.id === item.id);
    const {adjusted: dropped, ...origin} = item;
    Object.assign(base, origin);
    delete base.adjusted;
  }
  adjustments.clear();
}

export const forms = {
  site: places,
  slot: slots,
  occupation: Object.keys(occupations),
};

export function time(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

export function span(slot) {
  return time(slot.start) + '–' + time(slot.end);
}

export const initialTime = 420;
