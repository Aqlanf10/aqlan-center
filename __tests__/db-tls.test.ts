import { afterEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import {
  decideTls,
  parseDatabaseHost,
  pgTlsClientConfig,
  sslModeFromUrl,
  stripPgSslQueryParams,
} from "../lib/db-tls";
import { sslFor } from "../lib/db";

/**
 * اختبارات قرار TLS لاتصال PostgreSQL (P1.19).
 *
 * الهدف: التشفير والتحقق قرارٌ صريح مفهوم لا افتراض صامت — وكل حالة موثَّقة:
 * disable/محلي بلا TLS، CA مضبوط = تحقق كامل، بعيد بلا CA = تشفير مع تحذير،
 * وverify-full بلا CA = رفض فوري (لا يُخدَع الطلب الصريح).
 */

const LOCAL = "postgresql://ci@127.0.0.1:5433/aqlan_test?sslmode=disable";
const REMOTE = "postgresql://u:pw@db.example.com:5432/aqlan_prod";
const REMOTE_DISABLE = "postgresql://u:pw@db.example.com:5432/aqlan?sslmode=disable";
const TEST_CA = "-----BEGIN CERTIFICATE-----\nMIIBTESTCA\n-----END CERTIFICATE-----\n";

afterEach(() => {
  delete process.env.PGSSL_ROOT_CERT;
  delete process.env.PGSSL_ROOT_CERT_PEM;
  vi.unstubAllEnvs();
});

describe("قرار TLS لاتصال PostgreSQL", () => {
  it("sslmode=disable ⇒ بلا تشفير مع مضيف بعيد خارج سياق الإنتاج، مع تحذير (P1-FIX-9)", () => {
    vi.stubEnv("NODE_ENV", "test");
    delete process.env.DATABASE_ENVIRONMENT;
    delete process.env.RAILWAY_PROJECT_ID;
    const decision = decideTls(REMOTE_DISABLE);
    expect(decision.mode).toBe("disabled");
    expect(decision.ssl).toBe(false);
    expect(decision.warning).toMatch(/غير مشفّرة/);
  });

  it("sslmode=disable على مضيف بعيد في سياق إنتاج ⇒ رفض فوري بنيوي (P1-FIX-9)", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => decideTls(REMOTE_DISABLE)).toThrow(/سياسة TLS/);
    vi.unstubAllEnvs();
    vi.stubEnv("DATABASE_ENVIRONMENT", "production");
    expect(() => decideTls(REMOTE_DISABLE)).toThrow(/sslmode=disable/);
    vi.unstubAllEnvs();
    vi.stubEnv("RAILWAY_PROJECT_ID", "proj-1");
    expect(() => decideTls(REMOTE_DISABLE)).toThrow(/مرفوض/);
    vi.unstubAllEnvs();
    // المحلي يبقى مسموحًا حتى في الإنتاج (قاعدة الجهاز نفسه)
    vi.stubEnv("NODE_ENV", "production");
    expect(decideTls(LOCAL).mode).toBe("disabled");
    expect(decideTls(LOCAL).warning).toBeNull();
  });

  it("productionRuntime الصريح يفتّح disable البعيد، وتعطيله الصريح يسمح (أدوات/اختبارات)", () => {
    expect(() => decideTls(REMOTE_DISABLE, { productionRuntime: true })).toThrow();
    expect(decideTls(REMOTE_DISABLE, { productionRuntime: false }).mode).toBe("disabled");
    expect(decideTls(LOCAL, { productionRuntime: true }).mode).toBe("disabled");
  });

  it("مضيف محلي ⇒ بلا تشفير (قاعدة على الجهاز نفسه)", () => {
    const localNoParam = "postgresql://ci@localhost:5432/aqlan";
    expect(decideTls(localNoParam).mode).toBe("disabled");
    expect(decideTls("postgresql://ci@[::1]:5432/aqlan").mode).toBe("disabled");
    expect(decideTls(LOCAL).mode).toBe("disabled");
  });

  it("بعيد بلا CA ⇒ تشفير بلا تحقق + تحذير مسجَّل بصوت عالٍ", () => {
    const decision = decideTls(REMOTE);
    expect(decision.mode).toBe("encrypted-unverified");
    expect(decision.ssl).toEqual({ rejectUnauthorized: false });
    expect(decision.warning).toMatch(/rejectUnauthorized=false/);
  });

  it("CA مضبوط وقابل للقراءة ⇒ تحقق كامل (rejectUnauthorized=true مع الشهادة)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "aqlan-tls-"));
    try {
      const caPath = path.join(dir, "ca.pem");
      await writeFile(caPath, "-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----\n");
      const decision = decideTls(REMOTE, { rootCertPath: caPath });
      expect(decision.mode).toBe("verified");
      expect(decision.ssl).toEqual({
        rejectUnauthorized: true,
        ca: ["-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----\n"],
      });
      expect(decision.warning).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("CA مضبوط لكن غير قابل للقراءة ⇒ خطأ فوري صريح (لا سقوط صامت إلى بلا تحقق)", async () => {
    const decision = () => decideTls(REMOTE, { rootCertPath: "/nonexistent/ca.pem" });
    expect(decision).toThrow(/PGSSL_ROOT_CERT/);
    expect(decision).toThrow(/مرفوض/);
  });

  it("PGSSL_ROOT_CERT من البيئة (المتغير المعتمد للتكوين) يُحترم", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "aqlan-tls-"));
    try {
      const caPath = path.join(dir, "ca.pem");
      await writeFile(caPath, "CA-CONTENT");
      vi.stubEnv("PGSSL_ROOT_CERT", caPath);
      const decision = decideTls(REMOTE);
      expect(decision.mode).toBe("verified");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("PGSSL_ROOT_CERT_PEM المباشر ⇒ تحقق كامل بلا ملف داخل الحاوية", () => {
    vi.stubEnv("PGSSL_ROOT_CERT_PEM", TEST_CA);
    const decision = decideTls(REMOTE);
    expect(decision.mode).toBe("verified");
    expect(decision.ssl).toEqual({ rejectUnauthorized: true, ca: [TEST_CA] });
    expect(decision.warning).toBeNull();
  });

  it("rootCertPem الصريح يتقدم على مسار ملف غير صالح", () => {
    vi.stubEnv("PGSSL_ROOT_CERT", "/nonexistent/should-not-be-read.pem");
    const decision = decideTls(REMOTE, { rootCertPem: TEST_CA });
    expect(decision.mode).toBe("verified");
    expect(decision.ssl).toEqual({ rejectUnauthorized: true, ca: [TEST_CA] });
  });

  it("PGSSL_ROOT_CERT_PEM غير صالح ⇒ رفض فوري ولا سقوط إلى unverified", () => {
    vi.stubEnv("PGSSL_ROOT_CERT_PEM", "not-a-certificate");
    expect(() => decideTls(REMOTE)).toThrow(/PGSSL_ROOT_CERT_PEM/);
    expect(() => decideTls(REMOTE)).toThrow(/PEM/);
  });

  it("sslmode=verify-full بلا CA ⇒ رفض فوري — لا يُتعطَّل التحقق حين يُطلب صراحةً", () => {
    const verifyFull = "postgresql://u:pw@db.example.com:5432/aqlan?sslmode=verify-full";
    expect(() => decideTls(verifyFull)).toThrow(/verify-full/);
    expect(() => decideTls(verifyFull)).toThrow(/PGSSL_ROOT_CERT/);
    const verifyCa = "postgresql://u@h/db?sslmode=verify-ca";
    expect(() => decideTls(verifyCa)).toThrow();
  });

  it("sslmode=require بعيد بلا CA ⇒ تشفير بلا تحقق (متطلب الطبقة الأولى)", () => {
    const requireOnly = "postgresql://u:pw@db.example.com:5432/aqlan?sslmode=require";
    expect(decideTls(requireOnly).mode).toBe("encrypted-unverified");
  });

  it("يستخرج sslmode من الرابط (حالة الأحرف)", () => {
    expect(sslModeFromUrl(REMOTE_DISABLE)).toBe("disable");
    expect(sslModeFromUrl("postgresql://u@h/db?sslmode=VERIFY-FULL")).toBe("verify-full");
    expect(sslModeFromUrl(REMOTE)).toBeNull();
  });

  it("يفكّ هوية الهدف بلا كلمة سر أبدًا (لعرض CLI)", () => {
    const identity = parseDatabaseHost(REMOTE);
    expect(identity).toEqual({ host: "db.example.com", port: "5432", database: "aqlan_prod", user: "u" });
    const localIdentity = parseDatabaseHost(LOCAL);
    expect(localIdentity?.host).toBe("127.0.0.1");
    expect(localIdentity?.port).toBe("5433");
    expect(parseDatabaseHost("not a url")).toBeNull();
  });

  it("يرفض sslmode=no-verify في سياق الإنتاج أو عند تفعيل شهادة الجذر (P0)", () => {
    const noVerify = "postgresql://u:pw@postgres.railway.internal:5432/aqlan?sslmode=no-verify";
    expect(() => decideTls(noVerify, { productionRuntime: true })).toThrow(/sslmode=no-verify/);
    expect(() => decideTls(noVerify, { rootCertPem: TEST_CA })).toThrow(/sslmode=no-verify/);
  });

  it("sslFor في lib/db.ts يحافظ على شهادة الجذر ca ولا يسقطها، ويزيل معاملات SSL المتعارضة من الرابط", () => {
    vi.stubEnv("PGSSL_ROOT_CERT_PEM", TEST_CA);
    expect(sslFor(REMOTE)).toEqual({ rejectUnauthorized: true, ca: [TEST_CA] });
    const withQuery = "postgresql://u:pw@postgres.railway.internal:5432/aqlan?sslmode=verify-full&application_name=web";
    const stripped = stripPgSslQueryParams(withQuery);
    expect(stripped).not.toContain("sslmode=");
    expect(stripped).toContain("application_name=web");
  });
});

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTlv(0x30, Buffer.concat(items));
}

function derNameCn(cn: string): Buffer {
  const oidCn = Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]);
  const val = derTlv(0x0c, Buffer.from(cn, "utf8"));
  return derSeq(derTlv(0x31, derSeq(oidCn, val)));
}

function buildEphemeralX509Pem(params: {
  subjectCn: string;
  issuerCn: string;
  subjectPublicKey: crypto.KeyObject;
  issuerPrivateKey: crypto.KeyObject;
  isCa: boolean;
  dnsSans?: string[];
}): string {
  const algEcdsaSha256 = derSeq(Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const version = derTlv(0xa0, Buffer.from([0x02, 0x01, 0x02]));
  const serialBytes = crypto.randomBytes(16);
  serialBytes[0] &= 0x7f;
  serialBytes[0] |= 0x01;
  const serial = derTlv(0x02, serialBytes);
  const validity = derSeq(
    derTlv(0x17, Buffer.from("260101000000Z", "ascii")),
    derTlv(0x17, Buffer.from("360101000000Z", "ascii")),
  );
  const spki = params.subjectPublicKey.export({ type: "spki", format: "der" }) as Buffer;

  const exts: Buffer[] = [];
  // basicConstraints (2.5.29.19), critical = TRUE
  const bcValue = params.isCa ? derSeq(Buffer.from([0x01, 0x01, 0xff])) : derSeq();
  exts.push(
    derSeq(
      Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]),
      Buffer.from([0x01, 0x01, 0xff]),
      derTlv(0x04, bcValue),
    ),
  );
  if (params.isCa) {
    // keyUsage (2.5.29.15), critical = TRUE, keyCertSign | cRLSign
    exts.push(
      derSeq(
        Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x0f]),
        Buffer.from([0x01, 0x01, 0xff]),
        derTlv(0x04, Buffer.from([0x03, 0x02, 0x01, 0x06])),
      ),
    );
  } else if (params.dnsSans && params.dnsSans.length > 0) {
    // subjectAltName (2.5.29.17)
    const sanItems = params.dnsSans.map((d) => derTlv(0x82, Buffer.from(d, "ascii")));
    exts.push(
      derSeq(
        Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x11]),
        derTlv(0x04, derSeq(...sanItems)),
      ),
    );
  }

  const tbs = derSeq(
    version,
    serial,
    algEcdsaSha256,
    derNameCn(params.issuerCn),
    validity,
    derNameCn(params.subjectCn),
    spki,
    derTlv(0xa3, derSeq(...exts)),
  );
  const sig = crypto.sign("sha256", tbs, params.issuerPrivateKey);
  const certDer = derSeq(tbs, algEcdsaSha256, derTlv(0x03, Buffer.concat([Buffer.from([0x00]), sig])));
  const b64 = certDer.toString("base64").match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

async function withMockPgTlsServer(
  serverCertPem: string,
  serverKeyPem: string,
  fn: (port: number) => Promise<void>,
): Promise<void> {
  const PG_SSL_REQUEST = Buffer.from([0x00, 0x00, 0x00, 0x08, 0x04, 0xd2, 0x16, 0x2f]);
  // Minimal PostgreSQL backend frames after TLS upgrade: AuthenticationOk ('R') + ReadyForQuery ('Z', 'I')
  const AUTH_OK = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]);
  const READY_FOR_QUERY = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49]);
  // Simple Query response for SELECT 1: RowDescription + DataRow('1') + CommandComplete + ReadyForQuery
  const SIMPLE_SELECT_1_REPLY = Buffer.concat([
    Buffer.from([
      0x54, 0x00, 0x00, 0x00, 0x1b, 0x00, 0x01,
      0x6f, 0x6b, 0x00, // "ok\0"
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x17, // int4 OID 23
      0x00, 0x04, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00,
    ]),
    Buffer.from([
      0x44, 0x00, 0x00, 0x00, 0x0b, 0x00, 0x01,
      0x00, 0x00, 0x00, 0x01, 0x31, // "1"
    ]),
    Buffer.from([
      0x43, 0x00, 0x00, 0x00, 0x0d,
      0x53, 0x45, 0x4c, 0x45, 0x43, 0x54, 0x20, 0x31, 0x00, // "SELECT 1\0"
    ]),
    READY_FOR_QUERY,
  ]);

  const sockets = new Set<net.Socket>();
  const server = net.createServer((rawSocket) => {
    sockets.add(rawSocket);
    rawSocket.once("close", () => sockets.delete(rawSocket));
    rawSocket.once("error", () => {});
    rawSocket.once("data", (chunk) => {
      if (!chunk.equals(PG_SSL_REQUEST)) {
        rawSocket.destroy();
        return;
      }
      rawSocket.write("S");
      const tlsSock = new tls.TLSSocket(rawSocket, {
        isServer: true,
        cert: serverCertPem,
        key: serverKeyPem,
      });
      tlsSock.on("error", () => {
        rawSocket.destroy();
      });
      let startupHandled = false;
      tlsSock.on("data", (buf) => {
        if (!startupHandled) {
          startupHandled = true;
          tlsSock.write(Buffer.concat([AUTH_OK, READY_FOR_QUERY]));
          return;
        }
        if (buf[0] === 0x51) {
          // 'Q' Simple Query
          tlsSock.write(SIMPLE_SELECT_1_REPLY);
        } else if (buf[0] === 0x58) {
          // 'X' Terminate
          tlsSock.end();
        }
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;
  try {
    await fn(addr.port);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("مصافحة TLS الحقيقية لبروتوكول PostgreSQL (سلسلة الشهادات + هوية المضيف SAN)", () => {
  const trustedCaKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const trustedCaPem = buildEphemeralX509Pem({
    subjectCn: "root-ca",
    issuerCn: "root-ca",
    subjectPublicKey: trustedCaKeys.publicKey,
    issuerPrivateKey: trustedCaKeys.privateKey,
    isCa: true,
  });

  const rogueCaKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const rogueCaPem = buildEphemeralX509Pem({
    subjectCn: "rogue-root-ca",
    issuerCn: "rogue-root-ca",
    subjectPublicKey: rogueCaKeys.publicKey,
    issuerPrivateKey: rogueCaKeys.privateKey,
    isCa: true,
  });

  const serverKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serverCertPem = buildEphemeralX509Pem({
    subjectCn: "localhost",
    issuerCn: "root-ca",
    subjectPublicKey: serverKeys.publicKey,
    issuerPrivateKey: trustedCaKeys.privateKey,
    isCa: false,
    dnsSans: ["localhost", "postgres.railway.internal"],
  });
  const serverKeyPem = serverKeys.privateKey.export({ type: "pkcs8", format: "pem" }) as string;

  it("ينجح التحقق الكامل من سلسلة CA وهوية المضيف (DNS SAN) حتى مع وجود sslmode=verify-full في الرابط", async () => {
    await withMockPgTlsServer(serverCertPem, serverKeyPem, async (port) => {
      const cfg = pgTlsClientConfig(
        `postgresql://postgres:synthetic@127.0.0.1:${port}/aqlan_center_staging_v2?sslmode=verify-full`,
        {
          rootCertPem: trustedCaPem,
          servername: "postgres.railway.internal",
          productionRuntime: true,
        },
      );
      expect(cfg.mode).toBe("verified");
      const client = new Client({ connectionString: cfg.connectionString, ssl: cfg.ssl });
      try {
        await client.connect();
        const res = await client.query("SELECT 1 AS ok");
        expect(res.rows).toEqual([{ ok: 1 }]);
      } finally {
        await client.end().catch(() => {});
      }
    });
  });

  it("اختبار سلبي: يرفض الاتصال فورًا إذا كانت شهادة الخادم موقّعة من CA غير موثوقة", async () => {
    await withMockPgTlsServer(serverCertPem, serverKeyPem, async (port) => {
      const cfg = pgTlsClientConfig(
        `postgresql://postgres:synthetic@127.0.0.1:${port}/aqlan_center_staging_v2?sslmode=require`,
        {
          rootCertPem: rogueCaPem,
          servername: "postgres.railway.internal",
          productionRuntime: true,
        },
      );
      const client = new Client({ connectionString: cfg.connectionString, ssl: cfg.ssl });
      await expect(client.connect()).rejects.toThrow(/certificate|unable to verify|self[- ]signed/i);
      await client.end().catch(() => {});
    });
  });

  it("اختبار سلبي: يرفض الاتصال فورًا إذا طابقت CA لكن اسم الخادم لا يطابق SAN الشهادة", async () => {
    await withMockPgTlsServer(serverCertPem, serverKeyPem, async (port) => {
      const cfg = pgTlsClientConfig(
        `postgresql://postgres:synthetic@127.0.0.1:${port}/aqlan_center_staging_v2`,
        {
          rootCertPem: trustedCaPem,
          servername: "impostor-db.railway.internal",
          productionRuntime: true,
        },
      );
      const client = new Client({ connectionString: cfg.connectionString, ssl: cfg.ssl });
      await expect(client.connect()).rejects.toThrow(/Hostname\/IP does not match certificate's altnames|ERR_TLS_CERT_ALTNAME_INVALID/i);
      await client.end().catch(() => {});
    });
  });
});
