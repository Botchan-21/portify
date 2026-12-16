/*
 * Clean-room C11 GDExtension Steamworks stub skeleton for Godot 4 Android arm64-v8a.
 * Compile with NDK r28+ (-Wl,-z,max-page-size=16384 for 16 KB alignment) as:
 *   libgodotsteam.android.template_release.arm64.so
 *
 * Wire the GDExtensionInterfaceGetProcAddress hooks required by your target Godot 4.x
 * header version to register a no-op `Steam` singleton returning safe offline defaults.
 */
#include <stdint.h>
#include <stdbool.h>

typedef void *GDExtensionInterfaceGetProcAddress;
typedef void *GDExtensionClassLibraryPtr;

typedef struct {
    int32_t minimum_initialization_level;
    void *userdata;
    void (*initialize)(void *userdata, int32_t level);
    void (*deinitialize)(void *userdata, int32_t level);
} PortifyGDExtensionInit;

static void portify_steam_init(void *userdata, int32_t level) {
    (void)userdata;
    (void)level;
    /* Register clean-room Steam singleton + no-op methods (steamInit -> ok, isSubscribed -> true) */
}

static void portify_steam_deinit(void *userdata, int32_t level) {
    (void)userdata;
    (void)level;
}

__attribute__((visibility("default")))
bool godotsteam_library_init(
    GDExtensionInterfaceGetProcAddress p_get_proc_address,
    GDExtensionClassLibraryPtr p_library,
    PortifyGDExtensionInit *r_initialization
) {
    (void)p_get_proc_address;
    (void)p_library;
    if (!r_initialization) return false;
    r_initialization->minimum_initialization_level = 2; /* SCENE */
    r_initialization->userdata = 0;
    r_initialization->initialize = portify_steam_init;
    r_initialization->deinitialize = portify_steam_deinit;
    return true;
}
