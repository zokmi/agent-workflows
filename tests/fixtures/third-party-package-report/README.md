# collect_packages.py 測試夾具

`Acme.Widgets.dll` 是 `netstandard2.0` 受控組件（Deterministic、無 PDB），供測試 `assembly_namespaces` 的 ECMA-335 中繼資料解析。原始碼如下，以 `dotnet build -c Release` 建置：

```csharp
namespace Acme.Widgets { public class Gauge { } }
namespace Acme.Widgets.Charts { public class Bar { } }
namespace Acme.Hidden { internal class Secret { } }
namespace Microsoft.Extensions.DependencyInjection { public static class AcmeServiceCollectionExtensions { } }
```

預期解析出公開命名空間 `Acme.Widgets`、`Acme.Widgets.Charts` 與 `Microsoft.Extensions.DependencyInjection`，不含 internal 的 `Acme.Hidden`。
