import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelBudget, MODEL_BUDGET_DEFAULTS } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { resolveRunLimits, resolveTaskBudget, TASK_RUN_DEFAULTS, TASK_BUDGET_DEFAULTS } from '../../src/dshome/platform/studio/execution/contract.mjs';

test('task budget defaults are configurable and snapshot exposes task steps without currency',()=>{
  assert.equal(MODEL_BUDGET_DEFAULTS.maxTaskStepsPerHour,null);
  const budget=createModelBudget();
  const initial=budget.snapshot();
  assert.equal(initial.limits.maxTaskStepsPerHour,null);
  assert.deepEqual(initial.used,{calls:0,makerSteps:0,taskSteps:0,tokens:0});
  assert.deepEqual(initial.remaining,{calls:null,makerSteps:null,taskSteps:null,tokens:null});
  assert.equal(Object.hasOwn(initial.used,'cost'),false);
  assert.equal(JSON.stringify(initial).match(/cost|price|currency|费用|金额/i),null);
  const custom=createModelBudget({maxTaskStepsPerHour:2,maxCallsPerHour:3});
  assert.equal(custom.snapshot().limits.maxTaskStepsPerHour,2);
  assert.throws(()=>createModelBudget({maxTaskStepsPerHour:-1}),{code:'INVALID'});
  assert.throws(()=>createModelBudget({maxTaskStepsPerHour:1.5}),{code:'INVALID'});
  assert.throws(()=>createModelBudget({currency:1}),{code:'INVALID'});
});

test('task slots share hourly calls/tokens but count separately from maker steps',()=>{
  const budget=createModelBudget({maxCallsPerHour:4,maxMakerStepsPerHour:1,maxTaskStepsPerHour:1,maxTokensPerHour:1000,maxTokensPerCall:100});
  const maker=budget.reserve('maker'); maker.start(); maker.settle({inputTokens:10,outputTokens:5});
  const task=budget.reserve('task'); task.start();
  let snap=budget.snapshot();
  assert.deepEqual([snap.used.calls,snap.used.makerSteps,snap.used.taskSteps,snap.used.tokens],[2,1,1,15]);
  assert.equal(snap.remaining.taskSteps,0);
  task.settle({inputTokens:20,outputTokens:10,totalTokens:30});
  assert.deepEqual(budget.snapshot().used,{calls:2,makerSteps:1,taskSteps:1,tokens:45});
  assert.throws(()=>budget.reserve('task'),{code:'OVER_BUDGET'});
  assert.equal(budget.snapshot().used.calls,2,'rejected task step does not consume shared calls');
  const op=budget.reserve('operation'); op.start(); op.settle(null);
  snap=budget.snapshot();
  assert.deepEqual([snap.used.calls,snap.used.makerSteps,snap.used.taskSteps,snap.used.tokens],[3,1,1,45]);
  const held=budget.reserve('operation'); held.start();
  assert.equal(budget.snapshot().remaining.calls,0);
  assert.throws(()=>budget.reserve('operation'),{code:'OVER_BUDGET'});
  held.release();
  const cancelled=budget.reserve('operation'); cancelled.release();
  assert.equal(budget.snapshot().used.taskSteps,1);
  assert.equal(budget.snapshot().used.calls,3,'unused reservation is refunded');
});

test('task step reservation can be capacity-rejected and later reused',()=>{
  const budget=createModelBudget({maxActiveCalls:1,maxCallsPerHour:3,maxTaskStepsPerHour:2});
  const held=budget.reserve('operation'); held.start();
  const pending=budget.reserve('task');
  assert.throws(()=>pending.start(),{code:'CAPACITY'});
  assert.deepEqual([budget.snapshot().used.calls,budget.snapshot().used.taskSteps,budget.snapshot().activeCalls],[2,1,1]);
  pending.release();
  assert.deepEqual(budget.snapshot().used,{calls:1,makerSteps:0,taskSteps:0,tokens:0});
  held.release();
  const next=budget.reserve('task'); next.start(); next.settle({inputTokens:1,outputTokens:1,totalTokens:2});
  assert.deepEqual(budget.snapshot().used,{calls:1,makerSteps:0,taskSteps:1,tokens:2});
});

test('run and task budgets: step/call defaults tighten-only; timeout and token caps default null and honor HARD caps',()=>{
  assert.deepEqual(resolveRunLimits(),TASK_RUN_DEFAULTS);
  assert.deepEqual(resolveRunLimits(),{maxSteps:16,maxCalls:32,timeoutMs:null,maxTokensPerRun:null});
  assert.deepEqual(resolveRunLimits({maxSteps:10,maxCalls:20,timeoutMs:60_000,maxTokensPerRun:10_000}),{maxSteps:10,maxCalls:20,timeoutMs:60_000,maxTokensPerRun:10_000});
  assert.deepEqual(resolveRunLimits({maxSteps:10},{maxSteps:8,maxCalls:5}),{maxSteps:8,maxCalls:5,timeoutMs:null,maxTokensPerRun:null});
  assert.deepEqual(resolveRunLimits({timeoutMs:240_000,maxTokensPerRun:200_000}),{maxSteps:16,maxCalls:32,timeoutMs:240_000,maxTokensPerRun:200_000},'numeric timeout/token may exceed old defaults up to HARD');
  assert.throws(()=>resolveRunLimits({maxSteps:17}),{code:'INVALID'});
  assert.throws(()=>resolveRunLimits({maxSteps:10},{maxSteps:11}),{code:'OVER_BUDGET'});
  assert.throws(()=>resolveRunLimits({maxSteps:10},{unknown:1}),{code:'INVALID'});
  assert.throws(()=>resolveRunLimits({timeoutMs:600_001}),{code:'INVALID'});
  assert.throws(()=>resolveRunLimits({maxTokensPerRun:1_000_001}),{code:'INVALID'});
  assert.throws(()=>resolveRunLimits({maxTokensPerRun:0}),{code:'INVALID'});
  assert.throws(()=>resolveRunLimits({timeoutMs:60_000},{timeoutMs:null}),{code:'OVER_BUDGET'},'explicit null cannot loosen a numeric role cap');
  assert.throws(()=>resolveRunLimits({}, {timeoutMs:700_000}),{code:'OVER_BUDGET'});
  assert.deepEqual(resolveRunLimits({}, {timeoutMs:null,maxTokensPerRun:null}),{maxSteps:16,maxCalls:32,timeoutMs:null,maxTokensPerRun:null});
  assert.deepEqual(resolveTaskBudget(),TASK_BUDGET_DEFAULTS);
  assert.deepEqual(resolveTaskBudget({maxRuns:2,maxCalls:10,maxTokens:5000}),{maxRuns:2,maxCalls:10,maxTokens:5000});
  assert.equal(resolveTaskBudget({maxTokens:null}).maxTokens,null);
  assert.throws(()=>resolveTaskBudget({maxRuns:9}),{code:'OVER_BUDGET'});
  assert.throws(()=>resolveTaskBudget({maxCalls:97}),{code:'OVER_BUDGET'});
  assert.throws(()=>resolveTaskBudget({maxTokens:0}),{code:'INVALID'});
  assert.throws(()=>resolveTaskBudget({maxRuns:0}),{code:'INVALID'});
  assert.throws(()=>resolveTaskBudget({cost:1}),{code:'INVALID'});
});
