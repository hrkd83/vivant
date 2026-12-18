import { hostedPosts, type HostedPost } from '../server/headquarters.ts'

// Explicit allowlist for the specialist runtime. Do not accept arbitrary job
// titles from commissioned teams or display names as deployment roles.
export function isSpecialistRole(role: unknown): role is HostedPost {
  return typeof role === 'string' && Object.hasOwn(hostedPosts, role)
}

// Shared by employee deployment plans. The caller pins the approved image and
// employee definition. The API owns :stop (server/hostedSessions.ts). Foundry's
// idle timer is a fallback for a lost connection or abrupt application exit.
export function hostedDefinition(image: string, employeeId: string, revision: number, role?: HostedPost) {
  return {
    kind: 'hosted',
    container_configuration: { image },
    cpu: '0.25',
    memory: '0.5Gi',
    protocol_versions: [{ protocol: 'invocations_ws', version: '2.0.0' }],
    session_configuration: { idle_timeout_seconds: 120 },
    environment_variables: {
      PYTHONNOUSERSITE: '1',
      VIVANT_EMPLOYEE_ID: employeeId,
      VIVANT_DEFINITION_REVISION: String(revision),
      ...(role && { VIVANT_SPECIALIST_ROLE: role }),
    },
  }
}
