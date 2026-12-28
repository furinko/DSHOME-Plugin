import test from 'node:test';
import assert from 'node:assert/strict';
import { css } from '../../src/dshome/platform/navigation/style.mjs';

test('左栏筛选分段与主区分段控件语言一致（圆角轨道、边框与选中滑块阴影）', () => {
  assert.match(css, /\.whn-rail \.whn-filters\{[^}]*border-radius:10px/);
  assert.match(css, /\.whn-rail \.whn-filters\{[^}]*border:1px solid/);
  assert.match(css, /\.whn-rail \.whn-filters button\[aria-pressed=true\]\{[^}]*box-shadow/);
  assert.match(css, /\.whn-rail \.whn-filters button\[aria-pressed=true\]\{[^}]*font-weight:650/);
});
