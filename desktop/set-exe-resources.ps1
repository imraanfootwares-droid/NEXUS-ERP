param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Icon,
  [Parameter(Mandatory = $true)][string]$VersionFile
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class ExeResources {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeLibrary(IntPtr module);
  delegate bool EnumNameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
  delegate bool EnumLangProc(IntPtr module, IntPtr type, IntPtr name, ushort lang, IntPtr param);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumNameProc proc, IntPtr param);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, EnumLangProc proc, IntPtr param);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool EndUpdateResource(IntPtr handle, bool discard);

  const int RT_ICON = 3, RT_GROUP_ICON = 14, RT_VERSION = 16;

  class Entry { public int Id; public string Name; public ushort Lang; }

  static List<Entry> Find(IntPtr module, int type) {
    var found = new List<Entry>();
    EnumResourceNames(module, (IntPtr)type, (m, t, name, p) => {
      bool isId = ((ulong)name.ToInt64() >> 16) == 0;
      string text = isId ? null : Marshal.PtrToStringUni(name);
      int id = isId ? (int)name.ToInt64() : 0;
      EnumResourceLanguages(m, t, name, (m2, t2, n2, lang, p2) => {
        found.Add(new Entry { Id = id, Name = text, Lang = lang });
        return true;
      }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static void Write(IntPtr handle, int type, Entry e, byte[] data) {
    IntPtr name = e.Name == null ? (IntPtr)e.Id : Marshal.StringToHGlobalUni(e.Name);
    try {
      if (!UpdateResource(handle, (IntPtr)type, name, e.Lang, data, (uint)data.Length))
        throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      if (e.Name != null) Marshal.FreeHGlobal(name);
    }
  }

  public static void Apply(string exe, string icoPath, string versionPath) {
    byte[] ico = File.ReadAllBytes(icoPath);
    byte[] version = File.ReadAllBytes(versionPath);
    int count = BitConverter.ToUInt16(ico, 4);

    IntPtr module = LoadLibraryEx(exe, IntPtr.Zero, 0x00000002 | 0x00000020);
    if (module == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    List<Entry> groups, versions, oldIcons;
    try {
      groups = Find(module, RT_GROUP_ICON);
      versions = Find(module, RT_VERSION);
      oldIcons = Find(module, RT_ICON);
    } finally { FreeLibrary(module); }
    if (groups.Count == 0) groups.Add(new Entry { Id = 1, Lang = 1033 });
    if (versions.Count == 0) versions.Add(new Entry { Id = 1, Lang = 1033 });

    // Group directory: same as the .ico header, but each entry ends with a resource id.
    var group = new byte[6 + 14 * count];
    Array.Copy(ico, 0, group, 0, 6);
    var images = new List<byte[]>();
    for (int i = 0; i < count; i++) {
      int at = 6 + 16 * i;
      int size = BitConverter.ToInt32(ico, at + 8);
      int offset = BitConverter.ToInt32(ico, at + 12);
      var image = new byte[size];
      Array.Copy(ico, offset, image, 0, size);
      images.Add(image);
      Array.Copy(ico, at, group, 6 + 14 * i, 12);
      BitConverter.GetBytes((ushort)(i + 1)).CopyTo(group, 6 + 14 * i + 12);
    }

    IntPtr handle = BeginUpdateResource(exe, false);
    if (handle == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    bool ok = false;
    try {
      // Remove the stock images first so nothing of the default icon is left behind.
      foreach (var old in oldIcons) {
        IntPtr name = old.Name == null ? (IntPtr)old.Id : Marshal.StringToHGlobalUni(old.Name);
        UpdateResource(handle, (IntPtr)RT_ICON, name, old.Lang, null, 0);
        if (old.Name != null) Marshal.FreeHGlobal(name);
      }
      ushort lang = groups[0].Lang;
      for (int i = 0; i < count; i++) Write(handle, RT_ICON, new Entry { Id = i + 1, Lang = lang }, images[i]);
      foreach (var g in groups) Write(handle, RT_GROUP_ICON, g, group);
      foreach (var v in versions) Write(handle, RT_VERSION, v, version);
      ok = true;
    } finally {
      if (!EndUpdateResource(handle, !ok) && ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
  }
}
'@

[ExeResources]::Apply((Resolve-Path $Exe).Path, (Resolve-Path $Icon).Path, (Resolve-Path $VersionFile).Path)
Write-Host "Stamped icon and product name into $(Split-Path $Exe -Leaf)"
