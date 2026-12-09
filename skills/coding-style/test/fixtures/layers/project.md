---
csharp:
  naming:
    - symbols:
        kinds: [field]
        accessibilities: [private]
      style: camel_case
      prefix: _
      severity: error
  exclude: ["**/Generated/**"]
typescript:
  naming:
    - selector: variable
      modifiers: [const, global]
      format: [UPPER_CASE]
    - selector: parameter
      types: [string, number]
      modifiers: [destructured, unused]
      format: [snake_case]
  exclude: ["**/generated/**"]
---

# 專案規則

專案統一私有欄位前綴，並規定頂層常數使用 UPPER_CASE。
