import type { KubeObject } from "./types.ts";

/**
 * Checks for the tests: the closed shapes of the Kubernetes objects this
 * package renders, written down from the Kubernetes 1.30 and Gateway API v1
 * references. A field that is not here is a typo, or belongs here after a
 * look into the reference. It replaces no API server.
 */
type Shape = "string" | "number" | "boolean" | "map" | "port" | readonly [Shape] | Fields;
/** `field!` is required. */
interface Fields {
  readonly [field: string]: Shape;
}

const SELECTOR: Shape = { matchLabels: "map" };
const PEER: Shape = { namespaceSelector: SELECTOR, podSelector: SELECTOR, ipBlock: { "cidr!": "string", except: ["string"] } };
const POLICY_PORTS: Shape = [{ "protocol!": "string", "port!": "number" }];
const PROBE: Shape = { "httpGet!": { "path!": "string", "port!": "port" }, periodSeconds: "number" };

const SPECS: Readonly<Record<string, Shape>> = {
  "networking.k8s.io/v1 NetworkPolicy": {
    "podSelector!": SELECTOR,
    "policyTypes!": ["string"],
    "ingress!": [{ "from!": [PEER], "ports!": POLICY_PORTS }],
    "egress!": [{ "to!": [PEER], "ports!": POLICY_PORTS }],
  },
  "v1 Service": {
    "selector!": "map",
    "ports!": [{ "name!": "string", "protocol!": "string", "port!": "number", "targetPort!": "port" }],
  },
  "apps/v1 Deployment": {
    "replicas!": "number",
    "selector!": SELECTOR,
    "template!": {
      "metadata!": { "labels!": "map" },
      "spec!": {
        automountServiceAccountToken: "boolean",
        imagePullSecrets: [{ "name!": "string" }],
        "securityContext!": {
          runAsNonRoot: "boolean",
          runAsUser: "number",
          runAsGroup: "number",
          fsGroup: "number",
          seccompProfile: { "type!": "string" },
        },
        "containers!": [
          {
            "name!": "string",
            "image!": "string",
            ports: [{ name: "string", "containerPort!": "number" }],
            env: [
              { "name!": "string", value: "string", valueFrom: { "secretKeyRef!": { "name!": "string", "key!": "string", optional: "boolean" } } },
            ],
            readinessProbe: PROBE,
            livenessProbe: PROBE,
            lifecycle: { preStop: { sleep: { "seconds!": "number" } } },
            resources: { requests: "map", limits: "map" },
            securityContext: { allowPrivilegeEscalation: "boolean", readOnlyRootFilesystem: "boolean", capabilities: { drop: ["string"] } },
            volumeMounts: [{ "name!": "string", "mountPath!": "string", readOnly: "boolean" }],
          },
        ],
        volumes: [
          {
            "name!": "string",
            emptyDir: { sizeLimit: "string" },
            secret: { "secretName!": "string", defaultMode: "number", items: [{ "key!": "string", "path!": "string" }] },
          },
        ],
      },
    },
  },
  "gateway.networking.k8s.io/v1 HTTPRoute": {
    "parentRefs!": [{ "name!": "string", namespace: "string", sectionName: "string" }],
    "hostnames!": ["string"],
    "rules!": [{ "backendRefs!": [{ "name!": "string", "port!": "number" }] }],
  },
  "networking.k8s.io/v1 Ingress": {
    ingressClassName: "string",
    "tls!": [{ "hosts!": ["string"], "secretName!": "string" }],
    "rules!": [
      {
        "host!": "string",
        "http!": {
          "paths!": [
            { "path!": "string", "pathType!": "string", "backend!": { "service!": { "name!": "string", "port!": { "name!": "string" } } } },
          ],
        },
      },
    ],
  },
};

/** Every field of `object` that is unknown, missing or of the wrong type. */
export function shapeErrors(object: KubeObject): string[] {
  const kind = `${object.apiVersion} ${object.kind}`;
  const spec = SPECS[kind];
  if (spec === undefined) return [`${kind}: not a kind the standalone target renders`];
  const whole: Shape = {
    "apiVersion!": "string",
    "kind!": "string",
    "metadata!": { "name!": "string", "namespace!": "string", "labels!": "map" },
    "spec!": spec,
  };
  return check(object, whole, object.kind);
}

function check(value: unknown, shape: Shape, path: string): string[] {
  if (typeof shape === "string") return matches(value, shape) ? [] : [`${path}: expected ${shape}, found ${JSON.stringify(value)}`];
  if (isList(shape)) {
    if (!Array.isArray(value)) return [`${path}: expected a list, found ${JSON.stringify(value)}`];
    return value.flatMap((item, i) => check(item, shape[0], `${path}[${i}]`));
  }
  if (!isRecord(value)) return [`${path}: expected an object, found ${JSON.stringify(value)}`];
  const missing = Object.keys(shape).filter((field) => field.endsWith("!") && !(field.slice(0, -1) in value));
  return [
    ...missing.map((field) => `${path}.${field.slice(0, -1)}: missing`),
    ...Object.entries(value).flatMap(([field, item]) => {
      const inner = shape[field] ?? shape[`${field}!`];
      return inner === undefined ? [`${path}.${field}: unknown field`] : check(item, inner, `${path}.${field}`);
    }),
  ];
}

function matches(value: unknown, type: string): boolean {
  if (type === "map") return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
  if (type === "port") return typeof value === "string" || Number.isInteger(value);
  return type === "number" ? Number.isInteger(value) : typeof value === type;
}

function isList(shape: readonly [Shape] | Fields): shape is readonly [Shape] {
  return Array.isArray(shape);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
