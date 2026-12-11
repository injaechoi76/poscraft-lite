// 관리자 웹 사전: 부분 사전을 합친다. 화면에서는 이 파일의 `t` 를 쓴다.
import { createTranslator } from '@poscraft-lite/core';
import { ADMIN_CATALOG_DICT } from './catalog.js';
import { ADMIN_SETTINGS_DICT } from './settings.js';
import { ADMIN_TWO_PC_DICT } from './two-pc.js';
import { ADMIN_SETUP_DICT } from './setup.js';
import { ADMIN_RESTORE_DICT } from './restore.js';

export const ADMIN_DICT = { ...ADMIN_SETTINGS_DICT, ...ADMIN_CATALOG_DICT, ...ADMIN_TWO_PC_DICT, ...ADMIN_SETUP_DICT, ...ADMIN_RESTORE_DICT } as const;
export const t = createTranslator(ADMIN_DICT);
export { ADMIN_CATALOG_DICT, ADMIN_SETTINGS_DICT, ADMIN_TWO_PC_DICT, ADMIN_SETUP_DICT, ADMIN_RESTORE_DICT };
