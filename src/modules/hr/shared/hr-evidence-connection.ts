import { BadGatewayException, BadRequestException } from '@nestjs/common';

type Connection = {
  companyId: number;
  providerCode: string;
  purpose: 'KPI' | 'CREDENTIAL';
  url: string;
  tokenEnv?: string;
};

export function evidenceConnection(
  code: string,
  companyId: number,
  providerCode: string,
  purpose: Connection['purpose'],
) {
  let record: Connection;
  let url: URL;
  try {
    const registry = JSON.parse(
      process.env.HR_EVIDENCE_CONNECTIONS ?? '{}',
    ) as Record<string, Connection>;
    if (!Object.hasOwn(registry, code)) throw new Error();
    record = registry[code];
    url = new URL(record.url);
    if (
      record.companyId !== companyId ||
      record.providerCode !== providerCode ||
      record.purpose !== purpose ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      (record.tokenEnv !== undefined &&
        !/^HR_EVIDENCE_TOKEN_[A-Z0-9_]+$/.test(record.tokenEnv))
    )
      throw new Error();
  } catch {
    throw new BadRequestException(
      'This connection is unavailable for the selected company and provider.',
    );
  }
  const token = record.tokenEnv ? process.env[record.tokenEnv] : undefined;
  if (record.tokenEnv && !token)
    throw new BadRequestException(
      'The provider connection credential is unavailable.',
    );
  return { url, token };
}

export async function requestEvidence(
  connection: ReturnType<typeof evidenceConnection>,
  body: Record<string, unknown>,
): Promise<unknown> {
  try {
    const response = await fetch(connection.url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(connection.token
          ? { Authorization: `Bearer ${connection.token}` }
          : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (
      let result = await reader.read();
      !result.done;
      result = await reader.read()
    ) {
      size += result.value.byteLength;
      if (size > 2_000_000) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(result.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BadGatewayException(
      'The approved evidence provider could not deliver a valid response.',
    );
  }
}
