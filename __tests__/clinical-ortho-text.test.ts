import { expect, it } from "vitest";
import { checkOrthoSessionDraft } from "../lib/ortho-baseline";
const limits={upperWire:40,lowerWire:40,elasticNote:120,done:400,note:300};
for(const [field,limit] of Object.entries(limits)){
 const base = field === "done" ? { caseId: 1 } : { caseId: 1, done: "Synthetic review" };
 it(`${field} preserves exact trimmed boundary and refuses truncation`,()=>{
  expect(checkOrthoSessionDraft({...base,[field]:`  ${"x".repeat(limit)}  `})).toMatchObject({ok:true,value:{[field]:"x".repeat(limit)}});
  expect(checkOrthoSessionDraft({...base,[field]:"x".repeat(limit+1)})).toMatchObject({ok:false});
 });
 it.each([false,123,{},[],undefined])(`${field} refuses present nontext %j`,value=>expect(checkOrthoSessionDraft({...base,[field]:value})).toMatchObject({ok:false}));
 it.each([null,""," \t "])(`${field} handles blank/null normalization %j`,value=>expect(checkOrthoSessionDraft({...base,[field]:value})).toMatchObject(field==="done"?{ok:false}:{ok:true,value:{[field]:null}}));
}
it("keeps omitted optional text and whole-session absence compatible",()=>{
 expect(checkOrthoSessionDraft({caseId:1,done:"Synthetic review"})).toMatchObject({ok:true,value:{upperWire:null,lowerWire:null,elasticNote:null,done:"Synthetic review",note:null}});
 expect(checkOrthoSessionDraft({caseId:1})).toMatchObject({ok:false});
 expect(checkOrthoSessionDraft(null)).toEqual({ok:true,value:null});expect(checkOrthoSessionDraft(undefined)).toEqual({ok:true,value:null});
});
