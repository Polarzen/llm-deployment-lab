# 课堂证据单 · Simulation

来源、身份和独立完成情况未经认证。

```text
{
  "kind": "llmlab-classroom-evidence",
  "version": 1,
  "mode": "Simulation",
  "manifestFingerprint": "a3feffb4868707622e7cc6b164b414b2877a06ed4afba5828b65b547a93c049c",
  "lesson": "gpu-margin",
  "lessonVersion": 1,
  "axis": "context",
  "direction": "right-minus-left",
  "focus": 8472,
  "left": {
    "role": "left",
    "bytes": 16050,
    "sha256": "7f5e7a97f5fa87cd17d3c60d281712a28e558992ba96afd3deb78f72a3581826",
    "reportVersion": 1,
    "resourceRule": "phase3-resource-v1",
    "kvLayout": "q8_0-q8_0",
    "status": "complete",
    "completed": 3,
    "total": 3
  },
  "right": {
    "role": "right",
    "bytes": 16041,
    "sha256": "67f23ab45f859b4118b81868784e680bb8c40ce0305db43681739b220c74878c",
    "reportVersion": 1,
    "resourceRule": "phase3-resource-v1",
    "kvLayout": "q8_0-q8_0",
    "status": "complete",
    "completed": 3,
    "total": 3
  },
  "coverage": {
    "commonPlanned": 3,
    "commonExecuted": 3
  },
  "selection": {
    "side": "both",
    "value": 8472
  },
  "unit": "B",
  "facts": [
    {
      "left": {
        "value": 8472,
        "pool": "gpu",
        "status": "ready",
        "scope": "memory-only",
        "budgetBytes": 8589922304,
        "requiredBytes": 8589922304,
        "differenceBytes": 0,
        "reason": null
      },
      "right": {
        "value": 8472,
        "pool": "gpu",
        "status": "failed",
        "scope": "memory-only",
        "budgetBytes": 8589922303,
        "requiredBytes": 8589922304,
        "differenceBytes": -1,
        "reason": null
      },
      "otherPools": [
        {
          "left": {
            "value": 8472,
            "pool": "ram",
            "status": "ready",
            "scope": "memory-only",
            "budgetBytes": 17179869184,
            "requiredBytes": 0,
            "differenceBytes": 17179869184,
            "reason": null
          },
          "right": {
            "value": 8472,
            "pool": "ram",
            "status": "failed",
            "scope": "memory-only",
            "budgetBytes": 17179869184,
            "requiredBytes": 0,
            "differenceBytes": 17179869184,
            "reason": null
          }
        },
        {
          "left": {
            "value": 8472,
            "pool": "storage",
            "status": "ready",
            "scope": "memory-only",
            "budgetBytes": null,
            "requiredBytes": null,
            "differenceBytes": null,
            "reason": "not-mounted"
          },
          "right": {
            "value": 8472,
            "pool": "storage",
            "status": "failed",
            "scope": "memory-only",
            "budgetBytes": null,
            "requiredBytes": null,
            "differenceBytes": null,
            "reason": "not-mounted"
          }
        }
      ]
    }
  ],
  "operation": [
    "budget-minus-demand",
    "right-minus-left"
  ],
  "answer": {
    "delta": -1,
    "budgetDelta": -1,
    "demandDelta": 0
  },
  "reference": {
    "delta": -1,
    "budgetDelta": -1,
    "demandDelta": 0
  },
  "outcome": "correct",
  "referenceViewed": false,
  "limits": [
    "input-digests-match",
    "modeled-evidence-checked",
    "origin-and-independent-work-not-authenticated"
  ]
}
```
