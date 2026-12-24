import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({portal:vi.fn(),staff:vi.fn(),select:vi.fn(),meta:vi.fn(),file:vi.fn(),voice:vi.fn(),scope:vi.fn(),canonical:vi.fn()}));
vi.mock("@/lib/portal-server",()=>({requirePortalSession:mocks.portal}));
vi.mock("@/lib/session",()=>({requireSessionStrict:mocks.staff}));
vi.mock("@/lib/staff-session-admission",()=>({selectRequestStaffEnvelope:mocks.select}));
vi.mock("@/lib/patient-access",()=>({canAccessPatient:mocks.scope}));
vi.mock("@/lib/legacy-message-attachment",()=>({messageAttachmentMetadata:mocks.meta,admittedFileMessagePayload:mocks.file,admittedVoiceMessagePayload:mocks.voice}));
vi.mock("@/lib/canonical-message-attachment",()=>({canonicalMessageAttachmentResponse:mocks.canonical}));
import { GET as fileGet } from "../app/api/messages/file/[id]/route";
import { GET as voiceGet } from "../app/api/messages/voice/[id]/route";
const input = { params:Promise.resolve({id:"12"}) };
const request = new Request("http://localhost/api/messages/file/12");
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.portal.mockResolvedValue(null);
  mocks.staff.mockResolvedValue({ userId: 7,username:"SYN",role:"doctor" });
  mocks.select.mockResolvedValue({ kind:"legacy" });
  mocks.file.mockResolvedValue({ mime:"application/pdf",name:"SYN.pdf", data:"JVBERi0=" });
  mocks.voice.mockResolvedValue({ mime:"audio/webm",data:"YWJjZA==" });
  mocks.scope.mockResolvedValue(false);
});
describe.each([{kind:"file", get:fileGet,body:mocks.file},{kind:"voice",get:voiceGet,body:mocks.voice}])("$kind admission",({kind,get,body})=>{
  it("portal participant succeeds; unrelated portal is refused before any body and never falls back to staff",async()=>{
    mocks.meta.mockResolvedValue({senderType:"patient",senderPatientId:21,recipientType:"staff_all",recipientPatientId:null});
    mocks.portal.mockResolvedValue({patientId:21});
    const good=await get(request,input);
    expect(good.status).toBe(200);expect(good.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.meta).toHaveBeenCalledWith(12,kind);
    expect(body).toHaveBeenCalledTimes(1);
    body.mockClear();
    mocks.portal.mockResolvedValue({patientId:22});
    const other=await get(request,input);
    expect(other.status).toBe(403);expect(other.headers.get("cache-control")).toBe("private, no-store");
    expect(body).not.toHaveBeenCalled();expect(mocks.staff).not.toHaveBeenCalled();expect(mocks.select).not.toHaveBeenCalled();
  });
  it("permits only direct-message participants; rejects outside patient scope before bytes",async()=>{
    mocks.meta.mockResolvedValue({senderType:"user",senderUserId:7,recipientType:"user",recipientUserId:8});
    expect((await get(request,input)).status).toBe(200);
    body.mockClear();
    mocks.staff.mockResolvedValue({userId:9});
    expect((await get(request,input)).status).toBe(403);expect(body).not.toHaveBeenCalled();
    mocks.meta.mockResolvedValue({senderType:"patient",senderPatientId:21,recipientType:"staff_all"});
    expect((await get(request,input)).status).toBe(403);expect(body).not.toHaveBeenCalled();
  });
  it("deleted metadata and a concurrent deletion both fail closed and are no-store",async()=>{
    mocks.meta.mockResolvedValue(null);
    const deleted=await get(request,input);
    expect(deleted.status).toBe(404);expect(deleted.headers.get("cache-control")).toBe("private, no-store");expect(body).not.toHaveBeenCalled();
    mocks.meta.mockResolvedValue({senderType:"user",senderUserId:7,recipientType:"user",recipientUserId:8});
    body.mockResolvedValue(null);
    const raced=await get(request,input);
    expect(raced.status).toBe(404);expect(raced.headers.get("cache-control")).toBe("private, no-store");
  });
});
