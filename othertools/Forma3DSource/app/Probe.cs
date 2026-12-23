using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Forma3D;

// Values describe the incoming file. "baked" records conversions already made by a loader.
internal record Basis(string Name, string Up = "+Y", string Front = "+Z", string Hand = "R",
    double Unit = 1, string Note = "格式约定", bool BakedZ = false, double BakedUnit = 1);

internal static class Probe
{
    public const int Limit = 128 * 1024;

    static string Match(string s, string pattern) =>
        Regex.Match(s, pattern, RegexOptions.CultureInvariant | RegexOptions.IgnoreCase |
            RegexOptions.NonBacktracking).Groups[1].Value;
    static double Positive(string text, double fallback = 1) =>
        double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var n)
            && n is > 1e-12 and < 1e10 ? n : fallback;
    static string Front(string up) => up[1] == 'Z' ? "-Y" : "+Z";

    public static Basis Inspect(string extension, byte[] bytes)
    {
        var ext = extension.ToLowerInvariant();
        var s = Encoding.Latin1.GetString(bytes);
        if (ext=="fbx") return Fbx(s,bytes);
        var app = Match(s, @"\b(Blender|Maya|3ds Max|Houdini|SketchUp|Unreal Engine|Unity|ZBrush|Rhino)\b");
        switch (ext)
        {
            case "glb": case "gltf": case "vrm":
                return new("glTF 2.0", Note: app.Length > 0 ? $"{app} → glTF" : "glTF 标准坐标");
            case "dae":
                string up = Match(s, @"<up_axis>\s*([XYZ])_UP").ToUpperInvariant();
                double unit = Positive(Match(s, """<unit\b[^>]*\bmeter\s*=\s*["']([0-9e.+-]+)"""));
                string axis = up.Length == 1 ? "+" + up : "+Y";
                return new("COLLADA", axis, Front(axis), Unit:unit, Note:"读取 asset 元数据",
                    BakedZ:axis == "+Z", BakedUnit:unit);
            case "usd": case "usda": case "usdc": case "usdz":
                // Binary USD and packages are normalized by USDComposer.
                if (s.StartsWith("#usda")) {
                    bool zUp = Match(s, "upAxis\\s*=\\s*\"([ZY])\"").ToUpperInvariant() == "Z";
                    double meter = Positive(Match(s, @"metersPerUnit\s*=\s*([0-9e.+-]+)"));
                    return new("OpenUSD", zUp ? "+Z" : "+Y", zUp ? "-Y" : "+Z", Unit:meter,
                        Note:"读取 USD 舞台坐标", BakedZ:zUp, BakedUnit:meter);
                }
                return new("OpenUSD", Note:"导入器已处理舞台坐标");
            case "step": case "stp": case "iges": case "igs": case "brep":
                return new("Open CASCADE", "+Z", "-Y", Unit:0.001, Note:"毫米输出 · 推定 Z 向上");
            case "ifc":
                return new("IFC", Note:"已处理构件放置和项目单位");
            case "3mf": case "amf": case "stl": case "3dm":
                return new(ext.ToUpperInvariant(), "+Z", "-Y", Unit:0.001, Note:"推定 Z 向上和毫米");
            case "3ds":
                return new("3ds Max", "+Z", "-Y", Unit:0.01, Note:"3DS 原始坐标 · 厘米为推定值");
            case "vox": case "kmz":
                return new(ext.ToUpperInvariant(), Note:"导入器已处理轴向 · 单位推定");
            default:
                string label = app.Length == 0 ? ext.ToUpperInvariant() : app;
                var hint = Match(s, @"(?:#|comment)\s*up[_ ]?axis\s*[:= ]\s*([+-]?[XYZ])\b").ToUpperInvariant();
                if (hint.Length == 1) hint = "+" + hint;
                var u = Match(s, @"(?:#|comment)\s*units?\s*[:= ]\s*(mm|cm|m|in|ft)\b").ToLowerInvariant();
                var factor = u switch { "mm"=>0.001, "cm"=>0.01, "in"=>0.0254, "ft"=>0.3048, _=>1 };
                if (hint.Length > 0) return new(label, hint, Front(hint), Unit:factor,
                    Note:u.Length > 0 ? "读取文件注释" : "读取轴向 · 单位推定");
                return new(label, Unit:factor, Note:u.Length > 0 ? "轴向推定 · 单位来自注释" : "缺少约定 · 轴向和单位为推定值");
        }
    }

    static Basis Fbx(string s, byte[] bytes)
    {
        bool binary = s.StartsWith("Kaydara FBX Binary", StringComparison.Ordinal);
        // A Properties70 P record consists of four length-prefixed strings and a value.
        double? Property(string name)
        {
            if (!binary) {
                string value = Match(s, "P\\s*:\\s*\"" + name + "\"\\s*,[^,\\r\\n]*,[^,\\r\\n]*,[^,\\r\\n]*,\\s*([-+0-9.e]+)");
                return double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;
            }
            var pos = s.IndexOf(name, StringComparison.Ordinal);
            while (pos >= 0) {
                if (pos >= 5 && bytes[pos-5] == 'S' && BitConverter.ToInt32(bytes, pos-4) == name.Length) {
                    int p = pos + name.Length;
                    for (int i = 0; i < 3; i++) {
                        if (p + 5 > bytes.Length || bytes[p] != 'S') return null;
                        int n = BitConverter.ToInt32(bytes, p+1);
                        if (n < 0 || n > bytes.Length - p - 5) return null;
                        p += 5 + n;
                    }
                    if (p + 5 <= bytes.Length && bytes[p] == 'I') return BitConverter.ToInt32(bytes, p+1);
                    if (p + 9 <= bytes.Length && bytes[p] == 'D') return BitConverter.ToDouble(bytes, p+1);
                }
                pos = s.IndexOf(name, pos + name.Length, StringComparison.Ordinal);
            }
            return null;
        }
        string Axis(string key, string fallback)
        {
            var index = Property(key);
            if (index is not (0 or 1 or 2)) return fallback;
            return (Property(key + "Sign") == -1 ? "-" : "+") + "XYZ"[(int)index];
        }
        string up = Axis("UpAxis", "+Y"), front = Axis("FrontAxis", Front(up));
        if (up[1] == front[1]) front = Front(up);
        string right = Axis("CoordAxis", "");
        var hand = "R";
        if (right.Length == 2 && right[1] != up[1] && right[1] != front[1]) {
            int sign = (up[1] - 'X' + 1) % 3 == front[1] - 'X' ? 1 : -1;
            foreach (var a in new[]{ up, front, right }) if (a[0] == '-') sign *= -1;
            if (sign < 0) hand = "L";
        }
        double cm = Property("UnitScaleFactor") ?? 1;
        if (!(cm > 1e-9 && cm < 1e10)) cm = 1;
        return new("FBX", up, front, hand, cm / 100,
            Property("UpAxis") == null ? "轴向推定 · FBX 默认厘米" : "读取 GlobalSettings", up[1] == 'Z');
    }

    internal static void Check()
    {
        static void Assert(bool ok) { if (!ok) throw new InvalidDataException("Probe regression"); }
        var dae = Inspect("dae", "<unit meter=\"0.001\"/><up_axis>Z_UP</up_axis>"u8.ToArray());
        Assert(dae is { BakedZ:true, Unit:0.001, BakedUnit:0.001, Front:"-Y" });
        Assert(Inspect("fbx", "P: \"UpAxis\", \"int\", \"Integer\", \"\",2\nP: \"UnitScaleFactor\", \"double\", \"\", \"\",100"u8.ToArray())
            is { BakedZ:true, Up:"+Z", Unit:1 });
        Assert(Inspect("obj", "# up_axis: Z\n# units: mm"u8.ToArray()) is { Unit:0.001, Up:"+Z" });
        Assert(Inspect("usda", "#usda 1.0\nupAxis = \"Z\"\nmetersPerUnit = 0.01"u8.ToArray()) is {BakedZ:true,Unit:0.01});
        Assert(Inspect("glb", "Blender"u8.ToArray()) is { Up:"+Y", BakedZ:false });
    }
}
