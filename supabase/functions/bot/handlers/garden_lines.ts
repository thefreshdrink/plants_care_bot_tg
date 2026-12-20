// чистые помощники экрана «сад»: порядок комнат и «когда поливать» коротко.
// без базы и сети, чтобы их можно было проверить тестами (garden_lines_test.ts)
import type { Plant } from "../db.ts";
import type { WaterStatus } from "../watering.ts";
import { days } from "../texts.ts";
import { byRoom } from "./names.ts";

// комнаты в стабильном порядке: как растения легли в базу.
// порядок берём у byRoom (names.ts), чтобы сад, сводка и /week не разошлись
export function roomsOf(ps: Plant[]): string[] {
  return byRoom(ps.map((p) => ({ p }))).map(([room]) => room);
}

export const whenShort = (st: WaterStatus) =>
  st.due ? "сегодня" : st.daysLeft === 1 ? "завтра" : `через ${days(st.daysLeft)}`;
