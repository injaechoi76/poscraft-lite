import { publicDecrypt, randomBytes, constants as cryptoConstants } from 'node:crypto';
import net from 'node:net';
import { AdbMessageReader, encodeAdbMessage } from '../src/adb-client.js';

const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const A_OPEN = 0x4e45504f;
const A_OKAY = 0x59414b4f;
const A_CLSE = 0x45534c43;
const A_WRTE = 0x45545257;

/**
 * 테스트용 가짜 태블릿 adbd: 토큰 서명 확인 → 모르는 열쇠면 공개 열쇠를 받고 "허용"(approve) → 명령 · 설치.
 * 명령 출력은 respond(cmd) 로 정한다. 받은 명령 · 설치한 APK 를 기록한다.
 */
export function startFakeAdbd(opts: { approve: boolean; publicPem: string; respond?: (cmd: string) => string }) {
  const trustedPems: string[] = [];
  const commands: string[] = [];
  let installed: Buffer | null = null;
  const server = net.createServer((sock) => {
    const reader = new AdbMessageReader();
    let token = randomBytes(20);
    let installNeed = 0;
    let installGot: Buffer[] = [];
    let installStream: { local: number; remote: number } | null = null;
    const send = (c: number, a0: number, a1: number, d?: Buffer) => sock.write(encodeAdbMessage(c, a0, a1, d));
    const cnxn = () => send(A_CNXN, 0x01000001, 4096, Buffer.from('device::ro.product.name=fake;ro.product.model=FakeTab;features=cmd\0'));
    sock.on('data', (chunk) => {
      for (const m of reader.push(chunk)) {
        if (m.command === A_CNXN) {
          token = randomBytes(20);
          send(A_AUTH, 1, 0, token);
        } else if (m.command === A_AUTH && m.arg0 === 2) {
          const ok = trustedPems.some((pem) => {
            try {
              const dec = publicDecrypt({ key: pem, padding: cryptoConstants.RSA_PKCS1_PADDING }, m.data);
              return dec.subarray(dec.length - 20).equals(token);
            } catch {
              return false;
            }
          });
          if (ok) cnxn();
          else {
            token = randomBytes(20);
            send(A_AUTH, 1, 0, token);
          }
        } else if (m.command === A_AUTH && m.arg0 === 3) {
          if (opts.approve) {
            // 화면에서 "허용"을 눌렀다고 친다 (열쇠 형식은 adb-client.test 가 따로 검증한다)
            trustedPems.push(opts.publicPem);
            cnxn();
          }
        } else if (m.command === A_OPEN) {
          const service = m.data.toString('utf8').replace(/\0$/, '');
          const remote = 1000 + m.arg0;
          send(A_OKAY, remote, m.arg0);
          const size = /^exec:cmd package install -r -S (\d+)$/.exec(service);
          if (size) {
            installNeed = Number(size[1]);
            installGot = [];
            installStream = { local: m.arg0, remote };
          } else {
            const cmd = service.replace(/^exec:/, '');
            commands.push(cmd);
            send(A_WRTE, remote, m.arg0, Buffer.from(opts.respond?.(cmd) ?? `ran ${cmd}\n`));
            send(A_CLSE, remote, m.arg0);
          }
        } else if (m.command === A_WRTE && installStream) {
          installGot.push(Buffer.from(m.data));
          send(A_OKAY, installStream.remote, installStream.local);
          if (Buffer.concat(installGot).length >= installNeed) {
            installed = Buffer.concat(installGot);
            send(A_WRTE, installStream.remote, installStream.local, Buffer.from('Success\n'));
            send(A_CLSE, installStream.remote, installStream.local);
            installStream = null;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return {
    server,
    commands,
    installed: () => installed,
    async listen(): Promise<number> {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return (server.address() as net.AddressInfo).port;
    },
  };
}
