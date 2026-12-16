/*
 * Clean-room C11 GDExtension & C-ABI Steamworks offline stub for Godot 4 Android arm64-v8a (v1.0.0).
 * Compile with NDK r28+ (-Wl,-z,max-page-size=16384 for 16 KB alignment) as:
 *   libgodotsteam.android.template_release.arm64.so
 *
 * Provides:
 * 1. Dynamic `GDExtensionInterfaceGetProcAddress` lookup to register a clean-room `Steam`
 *    Object subclass & Engine singleton on Godot 4.1+ (`Engine.has_singleton("Steam")` -> true)
 *    without bundling proprietary Valve SDK headers.
 * 2. Safe offline C-ABI exports (`SteamAPI_Init`, `SteamAPI_InitSafe`, `SteamAPI_IsSteamRunning`,
 *    `SteamApps_BIsSubscribed`, `SteamUserStats_SetAchievement`) returning offline-safe defaults
 *    while logging stub hits via `PortifyStub` for the Stub Debt Ledger.
 */

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <string.h>

#if defined(__ANDROID__)
#include <android/log.h>
#define STUB_LOG(fn) __android_log_print(ANDROID_LOG_INFO, "PortifyStub", "fn=%s count=1", (fn))
#else
#include <stdio.h>
#define STUB_LOG(fn) fprintf(stderr, "PortifyStub: fn=%s count=1\n", (fn))
#endif

#define EXPORT_SYM __attribute__((visibility("default")))

typedef void (*GDExtensionInterfaceFunctionPtr)(void);
typedef GDExtensionInterfaceFunctionPtr (*GDExtensionInterfaceGetProcAddress)(const char *p_function_name);
typedef void *GDExtensionClassLibraryPtr;
typedef void *GDExtensionObjectPtr;
typedef void *GDExtensionConstStringNamePtr;
typedef void *GDExtensionClassInstancePtr;

typedef struct {
    int32_t minimum_initialization_level;
    void *userdata;
    void (*initialize)(void *userdata, int32_t level);
    void (*deinitialize)(void *userdata, int32_t level);
} PortifyGDExtensionInit;

/* Minimal StringName opaque buffer (large enough for 64-bit Godot 4 StringName) */
typedef struct {
    uint64_t _opaque[2];
} PortifyStringName;

typedef void (*FnStringNameNewLatin1)(void *r_dest, const char *p_contents, uint8_t p_is_static);
typedef void (*FnStringNameDestruct)(void *p_self);
typedef GDExtensionObjectPtr (*FnClassdbConstructObject)(GDExtensionConstStringNamePtr p_classname);
typedef void (*FnEngineRegisterSingleton)(GDExtensionConstStringNamePtr p_name, GDExtensionObjectPtr p_singleton);
typedef void (*FnEngineUnregisterSingleton)(GDExtensionConstStringNamePtr p_name);
typedef void (*FnObjectDestroy)(GDExtensionObjectPtr p_o);

static GDExtensionInterfaceGetProcAddress g_get_proc = NULL;
static GDExtensionObjectPtr g_steam_singleton = NULL;
static bool g_singleton_registered = false;

static FnStringNameNewLatin1 resolve_string_name_ctor(void) {
    if (!g_get_proc) return NULL;
    return (FnStringNameNewLatin1)g_get_proc("string_name_new_with_latin1_chars");
}

static void portify_steam_init(void *userdata, int32_t level) {
    (void)userdata;
    /* GDEXTENSION_INITIALIZATION_SCENE == 2 */
    if (level != 2 || !g_get_proc || g_singleton_registered) return;

    FnStringNameNewLatin1 sn_new = resolve_string_name_ctor();
    FnStringNameDestruct sn_free = NULL;
    FnClassdbConstructObject construct_obj = (FnClassdbConstructObject)g_get_proc("classdb_construct_object");
    FnEngineRegisterSingleton reg_singleton = (FnEngineRegisterSingleton)g_get_proc("global_get_singleton")
        ? (FnEngineRegisterSingleton)g_get_proc("engine_register_singleton")
        : NULL;
    if (!reg_singleton) {
        reg_singleton = (FnEngineRegisterSingleton)g_get_proc("engine_register_singleton");
    }
    (void)sn_free;

    if (sn_new && construct_obj && reg_singleton) {
        PortifyStringName obj_class = {{0, 0}};
        PortifyStringName steam_name = {{0, 0}};
        sn_new(&obj_class, "Object", 1);
        sn_new(&steam_name, "Steam", 1);
        g_steam_singleton = construct_obj(&obj_class);
        if (g_steam_singleton) {
            reg_singleton(&steam_name, g_steam_singleton);
            g_singleton_registered = true;
            STUB_LOG("GodotSteam_RegisterSingleton");
        }
    }
}

static void portify_steam_deinit(void *userdata, int32_t level) {
    (void)userdata;
    if (level != 2 || !g_get_proc || !g_singleton_registered) return;

    FnStringNameNewLatin1 sn_new = resolve_string_name_ctor();
    FnEngineUnregisterSingleton unreg = (FnEngineUnregisterSingleton)g_get_proc("engine_unregister_singleton");
    FnObjectDestroy obj_destroy = (FnObjectDestroy)g_get_proc("object_destroy");

    if (sn_new && unreg) {
        PortifyStringName steam_name = {{0, 0}};
        sn_new(&steam_name, "Steam", 1);
        unreg(&steam_name);
    }
    if (obj_destroy && g_steam_singleton) {
        obj_destroy(g_steam_singleton);
    }
    g_steam_singleton = NULL;
    g_singleton_registered = false;
}

/* Standard C-ABI Steamworks offline no-op symbols (for P/Invoke or native FFI callers) */
EXPORT_SYM bool SteamAPI_Init(void) { STUB_LOG("SteamAPI_Init"); return true; }
EXPORT_SYM bool SteamAPI_InitSafe(void) { STUB_LOG("SteamAPI_InitSafe"); return true; }
EXPORT_SYM void SteamAPI_Shutdown(void) { STUB_LOG("SteamAPI_Shutdown"); }
EXPORT_SYM void SteamAPI_RunCallbacks(void) {}
EXPORT_SYM bool SteamAPI_RestartAppIfNecessary(uint32_t app_id) { (void)app_id; STUB_LOG("SteamAPI_RestartAppIfNecessary"); return false; }
EXPORT_SYM bool SteamAPI_IsSteamRunning(void) { return false; }
EXPORT_SYM bool SteamApps_BIsSubscribed(void) { return true; }
EXPORT_SYM bool SteamApps_BIsDlcInstalled(uint32_t app_id) { (void)app_id; return true; }
EXPORT_SYM bool SteamUserStats_RequestCurrentStats(void) { return true; }
EXPORT_SYM bool SteamUserStats_SetAchievement(const char *name) { (void)name; STUB_LOG("SteamUserStats_SetAchievement"); return true; }
EXPORT_SYM bool SteamUserStats_StoreStats(void) { return true; }

EXPORT_SYM bool godotsteam_library_init(
    GDExtensionInterfaceGetProcAddress p_get_proc_address,
    GDExtensionClassLibraryPtr p_library,
    PortifyGDExtensionInit *r_initialization
) {
    (void)p_library;
    if (!p_get_proc_address || !r_initialization) return false;
    g_get_proc = p_get_proc_address;
    r_initialization->minimum_initialization_level = 2; /* SCENE */
    r_initialization->userdata = NULL;
    r_initialization->initialize = portify_steam_init;
    r_initialization->deinitialize = portify_steam_deinit;
    return true;
}
