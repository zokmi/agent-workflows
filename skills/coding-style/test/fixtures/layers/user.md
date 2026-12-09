---
csharp:
  naming:
    - symbols:
        kinds: [field]
        accessibilities: [private]
      style: camel_case
      prefix: m_
      severity: suggestion
  exclude: ["**/Personal/**"]
typescript:
  naming:
    - selector: variable
      modifiers: [global, const]
      format: [camelCase, UPPER_CASE]
    - selector: parameter
      types: [number, string]
      modifiers: [unused, destructured]
      format: [camelCase]
  exclude: ["**/personal/**"]
---

# 個人規則

個人偏好的私有欄位前綴及排除路徑。
