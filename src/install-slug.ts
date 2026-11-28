/**
 * Per-checkout install identifiers. Lets two NanoClaw installs coexist on
 * one host without clobbering each other's service registration or the
 * shared `nanoclaw-agent:latest` docker image tag.
 *
 * Slug is sha1(projectRoot)[:8] — deterministic per checkout path, stable
 * across re-runs, unique enough across installs.
 *
 * NANOCLAW_INSTALL_ID overrides the cwd derivation for deployments where
 * the checkout path is not a stable identity (copied or ephemeral trees), so
 * identity can come from the environment instead. The value flows into
 * docker labels, image names, and service unit names — hence the
 * conservative charset. Unset = today's behavior, byte-identical.
 */
import { createHash } from 'crypto';

const INSTALL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function getInstallSlug(projectRoot: string = process.cwd()): string {
  const override = process.env.NANOCLAW_INSTALL_ID;
  if (override) {
    if (!INSTALL_ID_PATTERN.test(override)) {
      throw new Error(`NANOCLAW_INSTALL_ID must be 1-32 chars of [a-z0-9_-] starting alphanumeric (got '${override}')`);
    }
    return override;
  }
  return createHash('sha1').update(projectRoot).digest('hex').slice(0, 8);
}

/**
 * Name prefixes setup gives this install's service. Fork §6.3: no `-v2-` infix.
 * peer-cleanup reads these, so it recognises the names this fork writes.
 */
export const LAUNCHD_LABEL_PREFIX = 'com.nanoclaw-';
export const SYSTEMD_UNIT_PREFIX = 'nanoclaw-';

/** launchd Label + plist basename. e.g. `com.nanoclaw-ab12cd34`. */
export function getLaunchdLabel(projectRoot?: string): string {
  return `${LAUNCHD_LABEL_PREFIX}${getInstallSlug(projectRoot)}`;
}

/** systemd unit name (no .service suffix). e.g. `nanoclaw-ab12cd34`. */
export function getSystemdUnit(projectRoot?: string): string {
  return `${SYSTEMD_UNIT_PREFIX}${getInstallSlug(projectRoot)}`;
}

/** Docker image base (no tag). e.g. `nanoclaw-agent-ab12cd34`. */
export function getContainerImageBase(projectRoot?: string): string {
  return `nanoclaw-agent-${getInstallSlug(projectRoot)}`;
}

/** Default full container image reference with `:latest` tag. */
export function getDefaultContainerImage(projectRoot?: string): string {
  return `${getContainerImageBase(projectRoot)}:latest`;
}
