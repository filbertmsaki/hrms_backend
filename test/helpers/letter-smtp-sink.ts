import { createServer, Server } from 'net';

/** Minimal loopback SMTP sink for exercising the real mail transport in tests. */
export async function createLetterSmtpSink(): Promise<{
  server: Server;
  port: number;
  messages: string[];
}> {
  const messages: string[] = [];
  const server = createServer((socket) => {
    let pending = '';
    let collecting = false;
    let message = '';
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    socket.on('data', (chunk: string) => {
      pending += chunk;
      let end: number;
      while ((end = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (collecting) {
          if (line === '.') {
            messages.push(message);
            message = '';
            collecting = false;
            socket.write('250 queued locally\r\n');
          } else {
            message += `${line}\r\n`;
          }
        } else if (/^EHLO /i.test(line)) {
          socket.write(
            '250-localhost\r\n250-AUTH PLAIN\r\n250 SIZE 10485760\r\n',
          );
        } else if (/^AUTH PLAIN /i.test(line)) {
          socket.write('235 authenticated\r\n');
        } else if (/^(MAIL FROM:|RCPT TO:|RSET|NOOP)/i.test(line)) {
          socket.write('250 OK\r\n');
        } else if (/^DATA$/i.test(line)) {
          collecting = true;
          socket.write('354 end with dot\r\n');
        } else if (/^QUIT$/i.test(line)) {
          socket.end('221 goodbye\r\n');
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('SMTP sink failed to bind');
  return { server, port: address.port, messages };
}
