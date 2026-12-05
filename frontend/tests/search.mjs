import test from 'node:test';
import assert from 'node:assert/strict';
import corpus from '../../shared/contracts/v1/neutral.json' with {type:'json'};
import {find} from '../src/lib/search.ts';
test('ordered stable database keys across both original representations',()=>{
  for (const [text,mode,expected] of [['مكتب','contains',[17,42]],['مكتب','prefix',[17]],['مكتب','suffix',[42]],['مَكْتَب','contains',[17]],['','contains',[]]])
    assert.deepEqual(find(corpus,{text,mode}).map(r=>r.id),expected);
});
