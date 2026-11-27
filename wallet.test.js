import {test} from 'node:test';import assert from 'node:assert/strict';import {reserve,settle,cancel} from './wallet.js';
test('stake reserved once and winner gets both contributions',()=>{const w={balance:1000,held:0};assert.ok(reserve(w,100));assert.equal(w.balance,900);assert.equal(reserve(w,100),false);assert.equal(settle(w,'player'),200);assert.equal(w.balance,1100);assert.equal(settle(w,'player'),0);});
test('loss consumes stake and cancellation refunds it',()=>{const w={balance:500,held:0};reserve(w,50);settle(w,'bot');assert.equal(w.balance,450);reserve(w,50);cancel(w);assert.equal(w.balance,450);assert.equal(w.held,0);});
test('invalid stakes cannot change wallet',()=>{const w={balance:100,held:0};for(const n of [0,-1,9,101,10.5,NaN,Infinity])assert.equal(reserve(w,n),false);assert.deepEqual(w,{balance:100,held:0});});
test('tie refunds stake',()=>{const w={balance:100,held:0};reserve(w,100);settle(w,'draw');assert.equal(w.balance,100);});
