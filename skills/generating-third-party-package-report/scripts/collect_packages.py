"""收集 .NET API 與 Angular 專案的第三方套件直接參考、授權中繼資料與原始碼使用證據，輸出 JSON。

用法：
  agent-workflows collect-packages <入口> [<入口> ...] [--include-first-party] [--no-usage]

入口：
  .NET     .csproj／.fsproj／.vbproj（沿 ProjectReference 遞迴展開）或 .sln
  Angular  package.json（同目錄有 angular.json 時一併解析 styles／scripts／assets／builder）
  目錄     只看最上層的上述檔案，不遞迴掃整個 repo

只收直接參考，不展開遞移相依。授權讀自本機套件快取（~/.nuget/packages、node_modules），
讀不到時欄位留空，由呼叫端另行查證，不要猜。
usage.status 只有 found／not-found 兩種；not-found 是「自動偵測沒命中」，不等於可移除。
入口不存在或檔案格式錯誤時略過該檔、在 stderr 與輸出的 skipped 列出原因，仍輸出 JSON 並以 1 結束。
沒有入口以 2 結束；未預期錯誤印出堆疊並以 3 結束，此時沒有 JSON。
"""
import json
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

# .NET 平台／Microsoft 自家套件的前綴，預設排除
FIRST_PARTY_PREFIXES = ("microsoft.", "system.", "runtime.", "netstandard.", "azure.")
DOTNET_PROJECT_EXT = (".csproj", ".fsproj", ".vbproj")
DOTNET_SOURCE_EXT = (".cs", ".cshtml", ".razor", ".vb", ".fs")
# 與框架共用、搜尋會誤判的命名空間根（套件常在此放擴充方法）
SHARED_NAMESPACE_ROOTS = ("System", "Microsoft.Extensions", "Microsoft.AspNetCore", "Microsoft.EntityFrameworkCore")
# Angular 框架核心：列為 framework 類別，報告可合併成一列
ANGULAR_FRAMEWORK = ("@angular/", "@angular-devkit/", "rxjs", "zone.js", "tslib")
# angular.json 存在時視為一定會用到的建置／測試工具鏈
ANGULAR_IMPLICIT = ("typescript", "tslib", "@angular/compiler", "@angular/compiler-cli",
                    "@angular/language-service", "@schematics/angular", "sass")
NPM_SOURCE_EXT =(".ts", ".js", ".mjs", ".cjs", ".scss", ".sass", ".less", ".css")
SKIP_DIRS = {"node_modules", "bin", "obj", "dist", ".angular", ".git", "coverage", "packages", ".vs"}
SAMPLE_LIMIT = 5
# 不當成使用證據的設定檔：套件清單、套件來源與開發工具設定，只列名稱不代表執行期會用到
DOTNET_CONFIG_EXCLUDE = {
    "packages.config", "nuget.config", "packages.lock.json", "package.json", "package-lock.json",
    "libman.json", "launchsettings.json", "global.json", "dotnet-tools.json", "omnisharp.json",
}
DOTNET_CONFIG_EXCLUDE_SUFFIX = (".deps.json",)
# 本次執行略過的檔案與原因，由 main 輸出；有任何一筆時以 1 結束
SKIPPED = []
# 只影響單一套件欄位（例如 node_modules 內 package.json 損毀）的警告，不改變退出碼
WARNINGS = []


def skip(path, reason):
    """記錄略過的檔案並在 stderr 提示，讓呼叫端知道結果不完整；同一檔案同一原因只記一次。"""
    if any(x["path"] == str(path) and x["reason"] == reason for x in SKIPPED):
        return
    SKIPPED.append({"path": str(path), "reason": reason})
    print(f"略過 {path}：{reason}", file=sys.stderr)


def warn(path, reason):
    """記錄部分資料無法讀取的警告（不改變退出碼）；同一檔案同一原因只記一次。"""
    if any(x["path"] == str(path) and x["reason"] == reason for x in WARNINGS):
        return
    WARNINGS.append({"path": str(path), "reason": reason})


def is_dotnet_runtime_config(path):
    """判斷 .NET 專案內的 .json／.config 是否可能承載執行期設定（排除套件清單、套件來源與工具設定檔）。"""
    name = path.name.lower()
    if name in DOTNET_CONFIG_EXCLUDE or name.endswith(DOTNET_CONFIG_EXCLUDE_SUFFIX):
        return False
    return not (name.endswith(".json") and (name.endswith(".runtimeconfig.json") or ".runtimeconfig." in name))


def strip_ns(tag):
    """去掉 XML 命名空間，回傳純標籤名。"""
    return tag.rsplit("}", 1)[-1]


def iter_files(root, exts):
    """遞迴列出 root 底下指定副檔名的檔案（不分大小寫），略過建置輸出與相依目錄。"""
    lower_exts = tuple(e.lower() for e in exts)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d.lower() not in SKIP_DIRS]
        for f in filenames:
            if f.lower().endswith(lower_exts):
                yield Path(dirpath) / f


def read_text(path):
    """以 UTF-8 讀檔（容許 BOM），失敗時回空字串。"""
    try:
        return path.read_text(encoding="utf-8-sig", errors="ignore")
    except OSError:
        return ""


def new_usage():
    """建立空的使用證據結構。"""
    return {"status": "not-found", "files": 0, "byProject": {}, "samples": [], "via": []}


def add_hit(usage, project, rel_path, via):
    """記錄一筆使用證據。"""
    usage["status"] = "found"
    usage["files"] += 1
    usage["byProject"][project] = usage["byProject"].get(project, 0) + 1
    if len(usage["samples"]) < SAMPLE_LIMIT:
        usage["samples"].append(rel_path)
    if via not in usage["via"]:
        usage["via"].append(via)


# ---------------------------------------------------------------- .NET

def assembly_namespaces(dll_path):
    """解析 .NET 組件的 ECMA-335 中繼資料，回傳公開型別的命名空間集合；非受控 DLL 回空集合。"""
    try:
        data = dll_path.read_bytes()
        pe = struct.unpack_from("<I", data, 0x3C)[0]
        if data[pe:pe + 4] != b"PE\0\0":
            return set()
        sections = struct.unpack_from("<H", data, pe + 6)[0]
        opt_size = struct.unpack_from("<H", data, pe + 20)[0]
        opt = pe + 24
        magic = struct.unpack_from("<H", data, opt)[0]
        cli_rva = struct.unpack_from("<I", data, opt + (96 if magic == 0x10B else 112) + 14 * 8)[0]
        if not cli_rva:
            return set()
        sec_table = [struct.unpack_from("<IIII", data, opt + opt_size + i * 40 + 8) for i in range(sections)]

        def offset(rva):
            for vsize, vaddr, rawsize, rawptr in sec_table:
                if vaddr <= rva < vaddr + max(vsize, rawsize):
                    return rva - vaddr + rawptr
            raise ValueError("RVA 不在任何 section")

        md = offset(struct.unpack_from("<I", data, offset(cli_rva) + 8)[0])
        ver_len = struct.unpack_from("<I", data, md + 12)[0]
        pos = md + 16 + ver_len
        stream_count = struct.unpack_from("<H", data, pos + 2)[0]
        pos += 4
        streams = {}
        for _ in range(stream_count):
            s_off = struct.unpack_from("<I", data, pos)[0]
            end = data.index(b"\0", pos + 8)
            streams[data[pos + 8:end].decode()] = md + s_off
            pos = (end + 4) & ~3
        tables = streams.get("#~") or streams.get("#-")
        strings = streams["#Strings"]
        heap_sizes = data[tables + 6]
        valid = struct.unpack_from("<Q", data, tables + 8)[0]
        rows, pos = {}, tables + 24
        for i in range(64):
            if valid >> i & 1:
                rows[i] = struct.unpack_from("<I", data, pos)[0]
                pos += 4
        str_size = 4 if heap_sizes & 1 else 2
        guid_size = 4 if heap_sizes & 2 else 2

        def idx_size(*tbls, bits=0):
            return 2 if max(rows.get(t, 0) for t in tbls) < (1 << (16 - bits)) else 4

        module_row = 2 + str_size + guid_size * 3
        typeref_row = idx_size(0, 26, 35, 1, bits=2) + str_size * 2
        typedef_row = 4 + str_size * 2 + idx_size(2, 1, 27, bits=2) + idx_size(4) + idx_size(6)
        pos += rows.get(0, 0) * module_row + rows.get(1, 0) * typeref_row
        fmt = "<I" if str_size == 4 else "<H"

        namespaces = set()
        for r in range(rows.get(2, 0)):
            row = pos + r * typedef_row
            flags = struct.unpack_from("<I", data, row)[0]
            ns_index = struct.unpack_from(fmt, data, row + 4 + str_size)[0]
            if flags & 0x7 == 1 and ns_index:  # Public、非巢狀
                start = strings + ns_index
                namespaces.add(data[start:data.index(b"\0", start)].decode("utf-8", "ignore"))
        return namespaces
    except (ValueError, struct.error, IndexError, KeyError, OSError, TypeError):
        return set()


def is_shared_namespace(namespace):
    """判斷命名空間是否落在與框架共用的根（套件在此通常只放 DI 擴充方法）。"""
    return any(namespace == root or namespace.startswith(root + ".") for root in SHARED_NAMESPACE_ROOTS)


def minimal_prefixes(namespaces):
    """把命名空間集合壓成最短前綴集合（NPOI.SS、NPOI.XSSF → NPOI），並排除與框架共用的根。"""
    result = []
    for n in sorted(n for n in namespaces if not is_shared_namespace(n)):
        if not any(n == p or n.startswith(p + ".") for p in result):
            result.append(n)
    return result


def find_central_versions(project_path):
    """往上層找 Directory.Packages.props，回傳中央版本管理的 {套件小寫名: 版本}。"""
    versions = {}
    for parent in [project_path.parent, *project_path.parents]:
        props = parent / "Directory.Packages.props"
        if props.exists():
            try:
                root = ET.parse(props).getroot()
            except (ET.ParseError, OSError) as e:
                skip(props, f"無法解析 XML（{e}），未在專案內寫版本的套件會缺版本與授權")
                break
            for el in root.iter():
                if strip_ns(el.tag) == "PackageVersion":
                    name = el.get("Include") or el.get("Update")
                    if name:
                        versions[name.lower()] = el.get("Version") or ""
            break
    return versions


def version_key(version):
    """把 NuGet 版本轉成可比較的鍵：數字段依序比較，正式版大於同號的預覽版，預覽標籤逐段比較（數字段依數值）。"""
    release, _, pre = version.partition("+")[0].partition("-")
    nums = []
    for part in release.split("."):
        nums.append(int(part) if part.isdigit() else -1)
    while len(nums) < 4:
        nums.append(0)
    if not pre:
        return tuple(nums), (1,)
    labels = tuple((0, int(x), "") if x.isdigit() else (1, 0, x.lower()) for x in pre.split("."))
    return tuple(nums), (0, labels)


# 可辨識的 NuGet 版本寫法：精確／最小版本、浮動（*）、區間（[a,b)）
VERSION_SPEC_RE = re.compile(r"^(?:[0-9][0-9a-z.+*-]*|\*|[\[(][0-9a-z.+, -]*[\])])$")
# NuGet 快取版本資料夾名稱，排除 .locks、tmp 等非版本目錄
VERSION_LABEL = r"[0-9a-z-]+(?:\.[0-9a-z-]+)*"
VERSION_SUFFIX = rf"(?:-{VERSION_LABEL})?(?:\+{VERSION_LABEL})?"
CACHED_VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+){1,3}" + VERSION_SUFFIX + "$", re.IGNORECASE)
RANGE_BOUND_RE = re.compile(r"[0-9]+(?:\.[0-9]+){0,3}" + VERSION_SUFFIX)


def is_prerelease(version):
    """判斷版本是否為預覽版（含 - 標籤）。"""
    return "-" in version.partition("+")[0]


def version_in_range(version, spec):
    """判斷版本是否落在 NuGet 區間寫法內（例如 [1.0,2.0)、(,3.0]、[1.2]）。"""
    inner = spec[1:-1]
    bounds = [part.strip() for part in inner.split(",")]
    if len(bounds) > 2 or any(part and not RANGE_BOUND_RE.fullmatch(part) for part in bounds):
        return False
    if "," not in inner:
        target = inner.strip()
        return spec.startswith("[") and spec.endswith("]") and bool(target) and version_key(version) == version_key(target)
    low, high = bounds
    if not low and not high:
        return False
    key = version_key(version)
    if low and (key < version_key(low) if spec[0] == "[" else key <= version_key(low)):
        return False
    if high and (key > version_key(high) if spec[-1] == "]" else key >= version_key(high)):
        return False
    return True


def resolve_cached_version(pkg_root, version):
    """依參考的版本寫法在 NuGet 快取挑出實際版本資料夾名稱，找不到回 None。

    浮動（8.*）取符合的最高版，spec 不含 - 時排除預覽版；區間依 NuGet 規則取符合的最低版；
    一般寫法正規化成三段（1.0 → 1.0.0）後只做精確比對，不借用快取中其他專案留下的版本。
    快取可能混有其他專案的版本，結果僅為近似，實際版本以 obj/project.assets.json 為準。
    """
    spec = version.strip().lower()
    # MSBuild 屬性（$(Ver)）或其他無法辨識的寫法不猜版本
    if not VERSION_SPEC_RE.match(spec) or not pkg_root.is_dir():
        return None
    if spec[0] in "[(" and "*" in spec:
        return None
    if "*" not in spec and spec[0] not in "[(":
        release, sep, rest = spec.partition("+")[0].partition("-")
        parts = release.split(".")
        if len(parts) == 4 and parts[3] == "0":
            parts = parts[:3]
        normalized = ".".join(parts + ["0"] * (3 - len(parts))) + sep + rest
        for candidate in (spec, normalized):
            if (pkg_root / candidate).is_dir():
                return candidate
        return None
    cached = [d.name for d in pkg_root.iterdir() if d.is_dir() and CACHED_VERSION_RE.match(d.name)]
    if "*" in spec:
        pattern = re.compile(re.escape(spec).replace(r"\*", ".*") + "$", re.IGNORECASE)
        matches = [v for v in cached if pattern.match(v) and ("-" in spec or not is_prerelease(v))]
        return max(matches, key=version_key) if matches else None
    # 區間：spec 未帶預覽標籤時，NuGet 不會選預覽版
    matches = [v for v in cached if ("-" in spec or not is_prerelease(v)) and version_in_range(v, spec)]
    return min(matches, key=version_key) if matches else None


def nuget_root():
    """回傳 NuGet 全域套件快取目錄（NUGET_PACKAGES 優先，否則 ~/.nuget/packages）。"""
    return Path(os.environ.get("NUGET_PACKAGES", Path.home() / ".nuget" / "packages"))


def read_nuget_package(name, version):
    """從 NuGet 全域快取讀 nuspec 與 lib 組件，回傳 (授權中繼資料, 命名空間清單, 是否只有原生庫, 是否有框架共用命名空間, 快取中實際版本或 None)。"""
    root = nuget_root()
    resolved = resolve_cached_version(root / name.lower(), version)
    if resolved is None:
        return {}, [], False, False, None
    pkg_dir = root / name.lower() / resolved
    meta = {}
    nuspecs = list(pkg_dir.glob("*.nuspec"))
    if nuspecs:
        try:
            nuspec_root = ET.parse(nuspecs[0]).getroot()
        except (ET.ParseError, OSError) as e:
            warn(nuspecs[0], f"無法解析 .nuspec（{e}），授權中繼資料留空")
        else:
            for el in nuspec_root.iter():
                tag = strip_ns(el.tag)
                text = (el.text or "").strip()
                if tag == "license":
                    # type="file" 時內容是套件內的檔名，需另讀檔判斷授權
                    meta["license"] = text if el.get("type") == "expression" else f"file:{pkg_dir / text}"
                elif tag == "licenseUrl" and "deprecateLicenseUrl" not in text:
                    meta.setdefault("licenseUrl", text)
                elif tag in ("description", "projectUrl", "authors") and text:
                    meta.setdefault(tag, text)
    namespaces = set()
    dlls = list((pkg_dir / "lib").rglob("*.dll")) or list((pkg_dir / "ref").rglob("*.dll"))
    for dll in dlls:
        namespaces |= assembly_namespaces(dll)
    native_only = not dlls and (pkg_dir / "runtimes").exists()
    has_extensions = any(is_shared_namespace(n) for n in namespaces)
    return meta, minimal_prefixes(namespaces), native_only, has_extensions, resolved


def projects_from_sln(sln):
    """從 .sln 取出所有 .NET 專案路徑；無法讀取或沒有任何 .NET 專案時記入略過並回空清單。"""
    try:
        text = sln.read_text(encoding="utf-8-sig", errors="ignore")
    except OSError as e:
        skip(sln, f"無法讀取（{e}）")
        return []
    found = re.findall(r'Project\("[^"]+"\)\s*=\s*"[^"]*",\s*"([^"]+\.(?:cs|fs|vb)proj)"', text, re.IGNORECASE)
    if not found:
        skip(sln, "方案內沒有 .csproj／.fsproj／.vbproj 專案")
    return [(sln.parent / p.replace("\\", os.sep)).resolve() for p in found]


def collect_dotnet(entry, include_first_party, seen, out):
    """解析一個 .NET 專案的 PackageReference，並沿 ProjectReference 遞迴。"""
    entry = entry.resolve()
    if entry in seen:
        return
    if not entry.exists():
        skip(entry, "專案檔不存在")
        return
    try:
        project_root = ET.parse(entry).getroot()
    except (ET.ParseError, OSError) as e:
        skip(entry, f"無法解析 XML（{e}）")
        return
    seen[entry] = entry.stem
    central = find_central_versions(entry)
    conditional_refs = {child for group in project_root.iter()
                        if strip_ns(group.tag) == "ItemGroup" and group.get("Condition")
                        for child in group if strip_ns(child.tag) == "ProjectReference"}
    for el in project_root.iter():
        tag = strip_ns(el.tag)
        if tag == "ProjectReference":
            raw_ref = el.get("Include")
            if not raw_ref or not raw_ref.strip():
                continue
            ref = raw_ref.strip().replace("\\", os.sep)
            if "$(" in ref or el.get("Condition") or el in conditional_refs:
                # 屬性路徑或條件式參考無法靜態解析，只提示，不視為缺檔
                warn(entry, f"未展開的 ProjectReference：{raw_ref}，請人工確認其套件")
                continue
            collect_dotnet((entry.parent / ref).resolve(), include_first_party, seen, out)
        elif tag == "PackageReference":
            name = el.get("Include") or el.get("Update")
            if not name or (not include_first_party and name.lower().startswith(FIRST_PARTY_PREFIXES)):
                continue
            version = el.get("Version") or el.get("VersionOverride") or ""
            if not version:
                child_ver = next((c for c in el if strip_ns(c.tag) == "Version"), None)
                version = (child_ver.text or "").strip() if child_ver is not None else central.get(name.lower(), "")
            item = out.setdefault(("nuget", name.lower()), {
                "ecosystem": "nuget", "name": name, "category": "runtime", "versions": {}, "projects": []})
            item["versions"].setdefault(version, []).append(entry.stem)
            item["projects"].append(entry.stem)
            if "meta" not in item or item.get("metaUnresolved"):
                meta, namespaces, native_only, di_ext, resolved = read_nuget_package(name, version)
                item.update({"meta": meta, "namespaces": namespaces, "nativeOnly": native_only, "diExtensions": di_ext})
                if resolved is None:
                    item["metaUnresolved"] = True
                else:
                    item.pop("metaUnresolved", None)
            else:
                resolved = resolve_cached_version(nuget_root() / name.lower(), version)
            if resolved is not None and resolved != version.strip().lower():
                # 各寫法各自記錄快取中實際採用的版本（不同專案可能寫 8.* 與 9.*）
                item.setdefault("resolvedVersions", {})[version] = resolved
            if el.get("PrivateAssets") or any(strip_ns(c.tag) == "PrivateAssets" for c in el):
                item["category"] = "build"


def scan_dotnet_usage(seen, packages):
    """搜尋所有已掃描 .NET 專案的原始碼與設定檔，以套件命名空間判斷使用情形。"""
    dir_to_project = {p.parent: name for p, name in seen.items()}

    def owner(path):
        # 取最深層（最接近檔案）的專案目錄
        for parent in path.parents:
            if parent in dir_to_project:
                return dir_to_project[parent]
        return "?"

    patterns = {}
    for item in packages:
        item["usage"] = new_usage()
        if item.get("namespaces"):
            alt = "|".join(re.escape(n) for n in item["namespaces"])
            # using 宣告、global using、別名 using，或完整限定名稱
            patterns[item["name"]] = re.compile(rf"(?<![\w.])(?:{alt})\b(?=\s*[.;])")
        if item.get("metaUnresolved"):
            item["usage"]["hint"] = ("授權與命名空間未解析：版本為空或 MSBuild 屬性（$(...)）時查 Directory.Packages.props／Directory.Build.props 的實際值，"
                                     "否則是 NuGet 快取沒有該版本，先 dotnet restore 再重跑；仍未解析時列為待確認，不可判為可移除")
        elif item.get("nativeOnly"):
            item["usage"]["hint"] = "原生庫，由包裝套件載入；包裝套件使用中即視為使用中"
        elif item.get("diExtensions"):
            item["usage"]["hint"] = "套件在 Microsoft.Extensions／AspNetCore 命名空間放了擴充方法，未命中時查 Startup／Program 的 AddXxx／UseXxx 呼叫"
    dirs = list(dir_to_project)
    roots = sorted({d for d in dirs if not any(o in d.parents for o in dirs)})
    for root in roots:
        for path in iter_files(root, DOTNET_SOURCE_EXT + (".config", ".json")):
            text = read_text(path)
            rel = str(path.relative_to(root.parent))
            proj = owner(path)
            for item in packages:
                if path.suffix.lower() in DOTNET_SOURCE_EXT:
                    pat = patterns.get(item["name"])
                    if pat and pat.search(text):
                        add_hit(item["usage"], proj, rel, "source")
                elif is_dotnet_runtime_config(path) and re.search(rf"\b{re.escape(item['name'])}\b", text):
                    # NLog.config、appsettings 的套件設定區段
                    add_hit(item["usage"], proj, rel, "config")


# ---------------------------------------------------------------- Angular／npm

SPECIFIER_RE = re.compile(
    r"""(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'".][^'"]*)['"]"""
    r"""|@(?:import|use|forward)\s+['"]~?([^'".][^'"]*)['"]""")


def package_of(specifier):
    """把 import 路徑轉成套件名（@scope/name/sub → @scope/name，name/sub → name）。"""
    parts = specifier.lstrip("~").split("/")
    return "/".join(parts[:2]) if parts[0].startswith("@") else parts[0]


def json_strings(node):
    """遞迴取出 JSON 內所有字串值。"""
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for v in node.values():
            yield from json_strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from json_strings(v)


def tsconfig_types(base, source_roots=()):
    """收集 tsconfig*.json 的 compilerOptions.types 名單（tsconfig 可能有註解，用正規式取）。"""
    types = set()
    for d in dict.fromkeys([base, base / "src", *source_roots]):
        if not d.is_dir():
            continue
        for ts in d.iterdir():
            name = ts.name.lower()
            if ts.is_file() and name.startswith("tsconfig") and name.endswith(".json"):
                for block in re.findall(r'"types"\s*:\s*\[([^\]]*)\]', read_text(ts)):
                    types |= set(re.findall(r'"([^"]+)"', block))
    return types


def collect_npm(entry, out, scan_usage):
    """解析 package.json 的 dependencies／devDependencies，授權讀 node_modules，並偵測 Angular 專案的使用情形。"""
    entry = entry.resolve()
    base = entry.parent
    try:
        data = json.loads(entry.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError("最上層不是物件")
        if not isinstance(data.get("name", ""), str):
            raise ValueError("name 必須是字串")
        sections = {s: data.get(s, {}) for s in ("dependencies", "devDependencies")}
        for section, deps in sections.items():
            if not isinstance(deps, dict) or any(not isinstance(v, str) for v in deps.values()):
                raise ValueError(f"{section} 必須是套件名稱對版本字串的物件")
    except OSError as e:
        skip(entry, f"無法讀取（{e}）")
        return
    except (ValueError, UnicodeDecodeError) as e:
        skip(entry, f"JSON 格式錯誤（{e}）")
        return
    project = data.get("name") or base.name
    items = []
    for section, deps in sections.items():
        for name, spec in deps.items():
            runtime_item = out.get(("npm", f"{base}:{name}"))
            if section == "devDependencies" and name in sections["dependencies"] and runtime_item:
                # 同時列在兩區時以執行期為準，另記錄 devDependencies 的寫法以便發現版本衝突
                runtime_item["alsoInDevDependencies"] = True
                runtime_item["devSpec"] = spec
                if spec != sections["dependencies"][name]:
                    runtime_item["versionConflict"] = True
                continue
            installed = base / "node_modules" / name / "package.json"
            meta, version, bins, peers = {}, "", [], []
            pkg = None
            if installed.exists():
                try:
                    pkg = json.loads(installed.read_text(encoding="utf-8-sig"))
                    if not isinstance(pkg, dict):
                        raise ValueError("最上層不是物件")
                    if not isinstance(pkg.get("version", ""), str):
                        raise ValueError("version 必須是字串")
                    if not isinstance(pkg.get("peerDependencies", {}), dict):
                        raise ValueError("peerDependencies 必須是物件")
                except (OSError, ValueError, UnicodeDecodeError) as e:
                    pkg = None
                    warn(installed, f"無法解析（{e}），版本與授權留空")
            if pkg is not None:
                version = pkg.get("version", "")
                lic = pkg.get("license") or pkg.get("licenses")
                if isinstance(lic, list):
                    lic = " OR ".join(str(x.get("type") or "") if isinstance(x, dict) else str(x) for x in lic)
                meta = {
                    "license": lic.get("type") if isinstance(lic, dict) else lic,
                    "description": pkg.get("description"),
                    "projectUrl": pkg.get("homepage"),
                    "deprecated": pkg.get("deprecated"),
                }
                b = pkg.get("bin")
                bins = list(b) if isinstance(b, dict) else ([name.split("/")[-1]] if b else [])
                peers = list(pkg.get("peerDependencies") or {})
            if name.startswith(ANGULAR_FRAMEWORK):
                category = "framework"
            elif name.startswith("@types/"):
                category = "types"
            else:
                category = "dev" if section == "devDependencies" else "runtime"
            item = out.setdefault(("npm", f"{base}:{name}"), {
                "ecosystem": "npm", "name": name, "versions": {}, "projects": []})
            item.update({"spec": spec, "category": category, "meta": meta, "bins": bins, "peers": peers,
                         "installed": installed.exists()})
            item["versions"].setdefault(version or spec, []).append(project)
            item["projects"].append(project)
            items.append(item)
    if scan_usage:
        scan_npm_usage(base, project, data, items)


def npm_source_roots(base, ng_data):
    """回傳要掃描的原始碼目錄：src，加上 angular.json 各專案的 sourceRoot／root（root 為空字串時視為 src），去掉被其他目錄包含者。"""
    candidates = {base / "src"}
    projects = ng_data.get("projects") if isinstance(ng_data, dict) else None
    if isinstance(projects, dict):
        for proj in projects.values():
            if not isinstance(proj, dict):
                continue
            for key in ("sourceRoot", "root"):
                rel = proj.get(key)
                if isinstance(rel, str) and rel.strip("./"):
                    candidates.add((base / rel).resolve())
    base = base.resolve()
    # 只掃 package.json 所在目錄底下的原始碼；../ 或絕對路徑指向的外部目錄由其自身的 package.json 負責
    dirs = sorted(d.resolve() for d in candidates if d.is_dir() and base in d.resolve().parents)
    return [d for d in dirs if not any(o != d and o in d.parents for o in dirs)]


def scan_npm_usage(base, project, data, items):
    """以 import／SCSS／angular.json／npm scripts／tsconfig types／karma 設定判斷 npm 套件是否被使用。"""
    by_name = {i["name"]: i for i in items}
    for i in items:
        i["usage"] = new_usage()

    def hit(name, rel, via):
        if name in by_name:
            add_hit(by_name[name]["usage"], project, rel, via)

    ng = base / "angular.json"
    ng_data = None
    if ng.exists():
        try:
            ng_data = json.loads(ng.read_text(encoding="utf-8-sig"))
            if not isinstance(ng_data, dict):
                raise ValueError("最上層不是物件")
        except OSError as e:
            ng_data = None
            skip(ng, f"無法讀取（{e}），未解析 Angular 設定")
        except (ValueError, UnicodeDecodeError) as e:
            ng_data = None
            skip(ng, f"JSON 格式錯誤（{e}），未解析 Angular 設定")
    # 原始碼與根目錄設定檔（karma.conf.js、protractor.conf.js 等）
    source_roots = npm_source_roots(base, ng_data)
    files = {p for d in source_roots for p in iter_files(d, NPM_SOURCE_EXT)}
    files |= {p for p in base.iterdir() if p.is_file() and p.suffix.lower() in (".js", ".ts", ".mjs", ".cjs")}
    for path in sorted(files):
        found = {package_of(a or b) for a, b in SPECIFIER_RE.findall(read_text(path))}
        for name in found:
            hit(name, str(path.relative_to(base)), "source")
    # angular.json：builder、styles、scripts、assets 引用 node_modules
    if ng_data is not None:
        for s in set(json_strings(ng_data)):
            m = re.match(r"(?:\./)?node_modules/((?:@[^/]+/)?[^/]+)", s)
            if m:
                hit(m.group(1), "angular.json", "angular.json styles/scripts/assets")
            elif re.match(r"^(?:@[\w.-]+/)?[\w.-]+:[\w-]+$", s):
                hit(s.split(":")[0], "angular.json", "angular.json builder")
    # npm scripts 呼叫的 CLI
    scripts = data.get("scripts") if isinstance(data.get("scripts"), dict) else {}
    tokens = set(re.findall(r"[@\w./-]+", " ".join(str(v) for v in scripts.values())))
    for i in items:
        if tokens & (set(i.get("bins", [])) | {i["name"]}):
            hit(i["name"], "package.json scripts", "npm scripts")
    # tsconfig types 與 @types 對應的本體套件
    types = tsconfig_types(base, source_roots)
    for i in items:
        if i["name"].startswith("@types/"):
            short = i["name"][7:]
            target = "@" + short.replace("__", "/") if "__" in short else short
            if short in types:
                hit(i["name"], "tsconfig types", "tsconfig types")
            elif target in by_name and by_name[target]["usage"]["status"] == "found":
                hit(i["name"], f"（{target} 的型別定義）", "types-of-used-package")
    # Angular 工具鏈隱含使用：不會出現在 import，但 ng build／ng test 需要
    if ng_data is not None:
        for name in ANGULAR_IMPLICIT:
            if name in by_name and by_name[name]["usage"]["status"] != "found":
                hit(name, "angular.json", "implicit（Angular 工具鏈）")
    if any(p.is_file() and p.name.lower().startswith("karma.conf.") for p in base.iterdir()):
        hit("karma", "karma.conf", "karma 設定檔")
    # 已使用套件的 peerDependencies：反覆傳遞直到沒有新增
    changed = True
    while changed:
        changed = False
        for user in items:
            if user["usage"]["status"] != "found":
                continue
            for peer in user.get("peers", []):
                if peer in by_name and by_name[peer]["usage"]["status"] != "found":
                    hit(peer, f"（{user['name']} 的 peerDependency）", f"peer of {user['name']}")
                    changed = True


# ---------------------------------------------------------------- main

def is_supported_entry(path):
    """判斷路徑是否為支援的專案或套件清單檔。"""
    return path.suffix.lower() in DOTNET_PROJECT_EXT + (".sln",) or path.name.lower() == "package.json"


def main(argv):
    include_first_party = "--include-first-party" in argv
    scan_usage = "--no-usage" not in argv
    entries = [Path(a) for a in argv if not a.startswith("--")]
    sys.stderr.reconfigure(encoding="utf-8")
    if not entries:
        print(__doc__, file=sys.stderr)
        return 2
    out, seen, roots, processed = {}, {}, [], set()
    for entry in entries:
        if not entry.exists():
            skip(entry, "入口不存在")
            continue
        if entry.is_file():
            files = [entry]
        else:
            try:
                files = sorted(p for p in entry.iterdir() if p.is_file() and is_supported_entry(p))
            except OSError as e:
                skip(entry, f"無法讀取目錄（{e}）")
                continue
            if not files:
                skip(entry, "目錄內沒有 .csproj／.fsproj／.vbproj／.sln／package.json")
                continue
        supported = [f for f in files if is_supported_entry(f)]
        for f in (f for f in files if f not in supported):
            skip(f, "不支援的檔案類型（只接受 .csproj／.fsproj／.vbproj／.sln／package.json）")
        for f in supported:
            # 同一檔案重複給（或目錄與檔案都給）只處理一次，避免專案與版本重複計數
            if f.resolve() in processed:
                continue
            processed.add(f.resolve())
            roots.append(str(f))
            if f.suffix.lower() == ".sln":
                for proj in projects_from_sln(f):
                    collect_dotnet(proj, include_first_party, seen, out)
            elif f.suffix.lower() in DOTNET_PROJECT_EXT:
                collect_dotnet(f, include_first_party, seen, out)
            elif f.name.lower() == "package.json":
                collect_npm(f, out, scan_usage)
    nuget = [i for k, i in out.items() if k[0] == "nuget"]
    if scan_usage and nuget:
        scan_dotnet_usage(seen, nuget)
    packages = []
    for item in out.values():
        item["projects"] = sorted(set(item["projects"]))
        item["versionConflict"] = item.get("versionConflict", False) or len(item["versions"]) > 1
        item.pop("bins", None)
        item.pop("peers", None)
        packages.append(item)
    result = {
        "entries": roots,
        "projectsScanned": sorted(set(seen.values())),
        "packages": sorted(packages, key=lambda p: (p["ecosystem"], p.get("category", ""), p["name"].lower())),
        "skipped": SKIPPED,
        "warnings": WARNINGS,
    }
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if SKIPPED else 0


def run_command():
    """由統一 CLI 在隔離的 Python 程序執行套件盤點。"""
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception:  # noqa: BLE001 — 未預期錯誤以 3 結束，和「有略過檔案」的 1 區分
        import traceback
        traceback.print_exc()
        sys.exit(3)


if __name__ == "__main__":
    print("Please use agent-workflows collect-packages", file=sys.stderr)
    sys.exit(2)
