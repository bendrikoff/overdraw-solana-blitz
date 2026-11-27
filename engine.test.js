import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deck,total,winner,botChoice} from './engine.js';
const hand=(...ranks)=>ranks.map(rank=>({rank,suit:'♠'}));
test('aces adjust without false busts',()=>{assert.equal(total(hand('A','A','9')),21);assert.equal(total(hand('A','K','5')),16);assert.equal(total(hand('K','Q','2')),22);});
test('deck has every card exactly once',()=>{const d=deck();assert.equal(d.length,52);assert.equal(new Set(d.map(c=>c.rank+c.suit)).size,52);});
test('duel resolves ties and busts',()=>{assert.equal(winner(hand('K','Q','2'),hand('3')),'bot');assert.equal(winner(hand('A','K'),hand('Q','J')),'player');assert.equal(winner(hand('K'),hand('Q')),'draw');});
test('bot does not knowingly bust and chases stopped opponent',()=>{assert.equal(botChoice(hand('K','Q','J'),hand('K','8'),hand('9')).action,'stand');assert.equal(botChoice(hand('2','9'),hand('K','8'),hand('K','Q'),{stopped:true}).index,0);});
