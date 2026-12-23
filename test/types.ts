import {createReactSignalStore,useStorePath} from '../src/index.js';
const store=createReactSignalStore({user:{name:'Ada'}, list:[{count:0}]});
store.setValue(['list',0,'count'],2);
store.batch(d=>{d.user.name='Lu';});
const exact:string|undefined=useStorePath(store,['user','name']);
void exact;
// @ts-expect-error path value must match the store schema
store.setValue(['list',0,'count'],'2');
// @ts-expect-error invalid child
store.setValue(['user','unknown'],'x');
// @ts-expect-error committed snapshots cannot be mutated
store.getSnapshot().user.name='write only through store';

type Payment = {type:'card'; last4:string}|{type:'wire'; iban:string};
declare const typed:import('../src/index.js').ReactSignalStore<{
 slots:readonly [{label:string},{amount:number}];
 rows:readonly {label:string}[];
 profile?:{id:number};
 payment:Payment;
}>;
typed.setValue(['slots',1,'amount'],21);
typed.setValue(['rows',9,'label'],'new');
typed.setValue(['profile','id'],42);
const label:string|undefined=useStorePath(typed,['slots',0,'label']);
const iban:string|undefined=useStorePath(typed,['payment','iban']);
void [label,iban];
// @ts-expect-error a fixed tuple has no third slot
typed.setValue(['slots',2],{label:'x'});
// @ts-expect-error another tuple slot has a different schema
typed.setValue(['slots',1,'label'],'bad');
// @ts-expect-error a union read must preserve the selected leaf type
const asNumber:number|undefined=useStorePath(typed,['payment','iban']);
// @ts-expect-error no unknown fields, even in a union
useStorePath(typed,['payment','other']);
// @ts-expect-error a write on the wrong variant would create a new field
typed.setValue(['payment','iban'],'x');
typed.setValue(['payment'],{type:'wire',iban:'x'});

import {jsnq} from '../src/jsnq.js';
import {where} from '@adsq/jsnq';
const rows=jsnq(typed,['rows']);
const firstLabel:string|undefined=rows.$queryOne(rows.where('label','===','abc'))?.label;
const liveLabel:string|undefined=rows.$liveQueryOne(where('label','===','abc')).getSnapshot()?.label;
const amount:number|undefined=jsnq(typed,['slots',1]).$queryOne()?.amount;
rows.$mutate(rows.where('label','===','a'),rows.update('label',s => s.toUpperCase()));
void [firstLabel,liveLabel,amount];
// @ts-expect-error invalid store tuple path
jsnq(typed,['slots',2]);
// @ts-expect-error invalid field on a row
rows.where('amount','===',3);
// @ts-expect-error label must be a string
rows.where('label','===',true);
// @ts-expect-error label must be a string
rows.update('label',1);
// @ts-expect-error result records are immutable
rows.$query()[0]!.label='changed';
// @ts-expect-error not an operator
rows.$mutate('update');

// JSON writes preserve tuple slots and optional properties even for readonly models.
typed.state.slots[1].amount++;
typed.state.rows.push({label: 'new'});
typed.state.rows[0]!.label = 'updated';
typed.state.profile ??= {id: 1};
delete typed.state.profile;
typed.batch(state => {
  if (state.payment.type === 'wire') state.payment.iban = 'a';
  state.rows.splice(1, 0, {label: 'insert'});
});
const size: number | undefined = useStorePath(typed, ['rows', 'length']);
const slots: 2 | undefined = useStorePath(typed, ['slots', 'length']);
void [size, slots];
// @ts-expect-error a readonly model still preserves its tuple length
typed.state.slots[2] = {amount: 2};
// @ts-expect-error a tuple slot cannot silently change shape
typed.state.slots[0].amount = 3;
// @ts-expect-error invalid array element
typed.state.rows.push({label: 1});
// @ts-expect-error writes need to narrow the variant first
typed.state.payment.iban = 'invalid';
// @ts-expect-error replacing only the discriminant could produce an invalid union
typed.setValue(['payment', 'type'], 'wire');
// @ts-expect-error array lengths are read paths, not ordinary field writes
typed.setValue(['rows', 'length'], 12);
// @ts-expect-error state itself is a stable handle, replace the root with replace()
store.state = {user: {name: ''}, list: []};
type Mode = {kind: 'auto' | 'fixed'; length: number};
declare const mode: import('../src/index.js').ReactSignalStore<Mode>;
mode.setValue(['kind'], 'fixed');
mode.setValue(['length'], 2);
// @ts-expect-error the selected field only accepts its declared modes
mode.setValue(['kind'], 'unknown');
