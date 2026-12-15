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
