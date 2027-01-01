import { Linking, Permission, PermissionsAndroid, Platform } from 'react-native';

export interface PermissionItemState {
  key: Permission;
  title: string;
  reason: string;
  granted: boolean;
  canAskAgain: boolean;
}

export interface RequiredPermissionsState {
  allGranted: boolean;
  anyBlockedPermanently: boolean;
  items: PermissionItemState[];
}

interface PermissionSpec {
  key: Permission;
  title: string;
  reason: string;
}

function getAndroidVersionNumber(): number {
  if (Platform.OS !== 'android') return 0;
  return typeof Platform.Version === 'number'
    ? Platform.Version
    : parseInt(String(Platform.Version), 10) || 0;
}

function getRequiredSpecs(): PermissionSpec[] {
  if (Platform.OS !== 'android') return [];
  const api = getAndroidVersionNumber();
  const specs: PermissionSpec[] = [];

  if (api >= 33) {
    specs.push({
      key: (PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES ??
        'android.permission.NEARBY_WIFI_DEVICES') as Permission,
      title: 'Nearby Wi-Fi devices',
      reason:
        'Lets LocalDrop discover phones and computers on the same Wi-Fi network or mobile hotspot without asking for your GPS location.',
    });
    specs.push({
      key: (PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS ??
        'android.permission.POST_NOTIFICATIONS') as Permission,
      title: 'Notifications',
      reason:
        'Shows live transfer and streaming progress so transfers stay active if you switch apps or turn off your screen.',
    });
  }

  if (api > 0 && api <= 28) {
    specs.push({
      key: PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
      title: 'Downloads storage',
      reason:
        'Needed on Android 8 and 9 to save received files directly into your Downloads/LocalDrop folder.',
    });
  }

  return specs;
}

export async function checkRequiredAndroidPermissions(): Promise<RequiredPermissionsState> {
  const specs = getRequiredSpecs();
  if (specs.length === 0) {
    return { allGranted: true, anyBlockedPermanently: false, items: [] };
  }

  const items = await Promise.all(
    specs.map(async (spec) => {
      const granted = await PermissionsAndroid.check(spec.key).catch(() => false);
      return {
        ...spec,
        granted,
        canAskAgain: true,
      };
    })
  );

  return {
    allGranted: items.every((item) => item.granted),
    anyBlockedPermanently: false,
    items,
  };
}

export async function requestRequiredAndroidPermissions(): Promise<RequiredPermissionsState> {
  const specs = getRequiredSpecs();
  if (specs.length === 0) {
    return { allGranted: true, anyBlockedPermanently: false, items: [] };
  }

  const missingSpecs: PermissionSpec[] = [];
  const currentGranted = new Map<Permission, boolean>();
  for (const spec of specs) {
    const ok = await PermissionsAndroid.check(spec.key).catch(() => false);
    currentGranted.set(spec.key, ok);
    if (!ok) {
      missingSpecs.push(spec);
    }
  }

  let results: Record<string, string> = {};
  if (missingSpecs.length > 0) {
    results = await PermissionsAndroid.requestMultiple(missingSpecs.map((s) => s.key)).catch(
      () => ({} as Record<string, string>)
    );
  }

  const items: PermissionItemState[] = specs.map((spec) => {
    const alreadyGranted = currentGranted.get(spec.key) === true;
    const result = results[spec.key];
    const granted = alreadyGranted || result === PermissionsAndroid.RESULTS.GRANTED;
    const neverAskAgain = !granted && result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;
    return {
      ...spec,
      granted,
      canAskAgain: !neverAskAgain,
    };
  });

  return {
    allGranted: items.every((item) => item.granted),
    anyBlockedPermanently: items.some((item) => !item.granted && !item.canAskAgain),
    items,
  };
}

export async function openAppPermissionSettings(): Promise<void> {
  await Linking.openSettings().catch(() => undefined);
}

export type MediaPermissionKind = 'images' | 'videos' | 'audio';

export interface MediaPermissionState {
  granted: boolean;
  limited: boolean;
  canAskAgain: boolean;
  permissionLabel: string;
  reason: string;
}

const VISUAL_SELECTED_PERMISSION =
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED' as Permission;

function getMediaPermissionSpec(kind: MediaPermissionKind): {
  key: Permission;
  label: string;
  reason: string;
  supportsPartialVisual: boolean;
} {
  const api = getAndroidVersionNumber();
  if (api >= 33) {
    if (kind === 'images') {
      return {
        key: (PermissionsAndroid.PERMISSIONS.READ_MEDIA_IMAGES ??
          'android.permission.READ_MEDIA_IMAGES') as Permission,
        label: 'Photos and images',
        reason: 'Allows LocalDrop to show thumbnails of your images so you can select and send them.',
        supportsPartialVisual: api >= 34,
      };
    }
    if (kind === 'videos') {
      return {
        key: (PermissionsAndroid.PERMISSIONS.READ_MEDIA_VIDEO ??
          'android.permission.READ_MEDIA_VIDEO') as Permission,
        label: 'Videos',
        reason: 'Allows LocalDrop to show thumbnails of your videos so you can select and send them.',
        supportsPartialVisual: api >= 34,
      };
    }
    return {
      key: (PermissionsAndroid.PERMISSIONS.READ_MEDIA_AUDIO ??
        'android.permission.READ_MEDIA_AUDIO') as Permission,
      label: 'Audio and music',
      reason: 'Allows LocalDrop to list audio files on your device so you can select and send them.',
      supportsPartialVisual: false,
    };
  }

  return {
    key: PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE,
    label: 'Media storage',
    reason:
      kind === 'images'
        ? 'Allows LocalDrop to show your images so you can select and send them.'
        : kind === 'videos'
        ? 'Allows LocalDrop to show your videos so you can select and send them.'
        : 'Allows LocalDrop to list your audio files so you can select and send them.',
    supportsPartialVisual: false,
  };
}

export async function checkMediaPermission(
  kind: MediaPermissionKind
): Promise<MediaPermissionState> {
  if (Platform.OS !== 'android') {
    return {
      granted: true,
      limited: false,
      canAskAgain: true,
      permissionLabel: 'Media',
      reason: '',
    };
  }
  const spec = getMediaPermissionSpec(kind);
  const fullGranted = await PermissionsAndroid.check(spec.key).catch(() => false);
  if (fullGranted) {
    return {
      granted: true,
      limited: false,
      canAskAgain: true,
      permissionLabel: spec.label,
      reason: spec.reason,
    };
  }
  if (spec.supportsPartialVisual) {
    const partialGranted = await PermissionsAndroid.check(VISUAL_SELECTED_PERMISSION).catch(
      () => false
    );
    if (partialGranted) {
      return {
        granted: true,
        limited: true,
        canAskAgain: true,
        permissionLabel: spec.label,
        reason: spec.reason,
      };
    }
  }
  return {
    granted: false,
    limited: false,
    canAskAgain: true,
    permissionLabel: spec.label,
    reason: spec.reason,
  };
}

export async function requestMediaPermission(
  kind: MediaPermissionKind
): Promise<MediaPermissionState> {
  if (Platform.OS !== 'android') {
    return {
      granted: true,
      limited: false,
      canAskAgain: true,
      permissionLabel: 'Media',
      reason: '',
    };
  }
  const spec = getMediaPermissionSpec(kind);
  const alreadyFull = await PermissionsAndroid.check(spec.key).catch(() => false);
  if (alreadyFull) {
    return {
      granted: true,
      limited: false,
      canAskAgain: true,
      permissionLabel: spec.label,
      reason: spec.reason,
    };
  }

  const keysToRequest: Permission[] = spec.supportsPartialVisual
    ? [spec.key, VISUAL_SELECTED_PERMISSION]
    : [spec.key];

  const results = await PermissionsAndroid.requestMultiple(keysToRequest).catch(
    () => ({} as Record<string, string>)
  );

  const mainResult = results[spec.key];
  if (mainResult === PermissionsAndroid.RESULTS.GRANTED) {
    return {
      granted: true,
      limited: false,
      canAskAgain: true,
      permissionLabel: spec.label,
      reason: spec.reason,
    };
  }

  if (spec.supportsPartialVisual) {
    const partialResult = results[VISUAL_SELECTED_PERMISSION];
    const partialAlready =
      partialResult === PermissionsAndroid.RESULTS.GRANTED ||
      (await PermissionsAndroid.check(VISUAL_SELECTED_PERMISSION).catch(() => false));
    if (partialAlready) {
      return {
        granted: true,
        limited: true,
        canAskAgain: true,
        permissionLabel: spec.label,
        reason: spec.reason,
      };
    }
  }

  const neverAskAgain = mainResult === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;
  return {
    granted: false,
    limited: false,
    canAskAgain: !neverAskAgain,
    permissionLabel: spec.label,
    reason: spec.reason,
  };
}

