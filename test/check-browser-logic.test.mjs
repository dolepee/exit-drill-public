import assert from 'node:assert/strict';
import test from 'node:test';
const cks='FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF';
const response={verdict:'PASS',chosen:cks,slot:478897281,amount:{usd:'1000.00'},venues:[{pool:cks,status:'verified',modeledProceeds:{usd:'970.42'}}],
 floor:{usd:'950.00',lossBps:500},scenario:{status:'MODELED',hypothetical:true,basis:'USER_SELECTED',stressedUsd:'942.17',
  clearsFloor:false,positionLimit:{status:'MODELED',usd:'850.89',proceedsUsd:'808.345652',floorUsd:'808.345500'}}};
class TestElement {
 hidden=false; value=''; textContent=''; dataset={}; listeners={};
 addEventListener(kind,handler){this.listeners[kind]=handler;}
 replaceChildren(){}
 append(){}
 focus(){}
 fire(kind){return this.listeners[kind]?.({preventDefault(){}});}
}
test('changing inputs retires the previous size offer and an in-flight response',async t=>{
 const nodes=new Map();
 const get=id=>{if(!nodes.has(id))nodes.set(id,new TestElement());return nodes.get(id);};
 t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify(response)));
 const original=globalThis.document;
 globalThis.document={getElementById:get,createElement:()=>new TestElement()};
 t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
 await import('../web/assets/check.mjs');
 get('example').fire('click');
 await get('live-form').fire('submit');
 assert.equal(get('try-stress').hidden,false);
 const retired=get('try-stress').onclick;
 retired();
 assert.equal(get('live-size').value,'850.89');
 assert.match(get('live-input-summary').textContent,/\$1,000\.00/);
 assert.equal(fetch.mock.callCount(),1);
 get('live-stress').value='25';
 get('live-stress').fire('input');
 assert.equal(get('try-stress').hidden,true);
 assert.equal(get('try-panel').hidden,true);
 assert.match(get('live-note').textContent,/previous inputs/);
 get('live-size').value='900';
 retired();
 assert.equal(get('live-size').value,'900');
 get('example').fire('click');
 const next=get('live-form').fire('submit');
 get('live-loss').value='4.5';
 get('live-loss').fire('input');
 await next;
 assert.equal(get('try-stress').hidden,true);
 assert.equal(get('live-status').textContent,'Inputs changed');
});

test('visitor cap explains the wait and offers recorded evidence',async t=>{
 const nodes=new Map();
 const get=id=>{if(!nodes.has(id))nodes.set(id,new TestElement());return nodes.get(id);};
 t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({error:'VISITOR_LIMIT_REACHED'}),{status:429,headers:{'retry-after':'3600'}}));
 const original=globalThis.document;
 globalThis.document={getElementById:get,createElement:()=>new TestElement()};
 t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
 await import('../web/assets/check.mjs?test=visitor-cap');
 get('example').fire('click');
 await get('live-form').fire('submit');
 assert.match(get('live-status').textContent,/your connection/);
 assert.match(get('cap-reset').textContent,/00:00 UTC/);
 assert.equal(get('recorded-option').hidden,false);
 assert.equal(get('try-stress').hidden,true);
});
