import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getImageUrl } from '@/src/Libs/apiClient';
import { createPortal } from 'react-dom';
import {
  Users,
  Search,
  Plus,
  ShieldAlert,
  Trash2,
  Pencil,
  CheckCircle,
  LogOut,
  Eye,
  EyeOff,
} from 'lucide-react';
import { MetricCard } from '@/src/Features/Admin/components/MetricCard';
import { userApi, User } from '@/src/Endpoints/userApi';
import { useToast } from '@/src/Hooks/useToast';
import { ConfirmModal } from '@/src/Features/Admin/components/ConfirmModal';
import { useCachedQuery } from '@/src/Hooks/useCachedQuery';
import { useDebounce } from '@/src/Hooks/useDebounce';
import { Pagination } from '@/src/Components/Shared/Pagination';
import {
  usePersistentState,
  useScrollRestoration,
  usePagination,
  revalidateCacheByPrefix,
  useModalSafeCmsSync,
  findPageForItemIndex,
} from '@/src/Hooks';
import { PAGE_SIZE_OPTIONS } from '@/src/Hooks/usePagination';
import { useUndoDelete } from '@/src/Hooks/useUndoDelete';
import { UndoDeleteToast } from '@/src/Components/Shared/UndoDeleteToast';
import { compressUploadImageIfNeeded } from '@/src/Libs/imageUploadCompression';
import { enqueueUploadJob } from '@/src/Libs/uploadJobManager';

interface UsersBundle {
  users: User[];
  me: User | null;
}

export function UserManagement() {
  const [searchQuery, setSearchQuery] = usePersistentState<string>('admin:users:search', '', {
    storage: 'session',
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{ isOpen: boolean; title: string; message: string; onConfirm: () => void } | null>(null);
  const { showToast, upsertToast, updateToast, removeToast } = useToast();
  const { undoState, triggerDelete, cancelDelete, executeNow } = useUndoDelete();

  const {
    data: cachedBundle,
    isLoading,
    error,
    refetch,
    mutate,
  } = useCachedQuery<UsersBundle>({
    key: 'admin:users',
    fetcher: async () => {
      const [users, me] = await Promise.all([userApi.getAllUsers(), userApi.me()]);
      return { users, me };
    },
    staleTimeMs: 30_000,
    listenCmsUpdate: false,
    persistStorage: true,
  });

  const { captureNow, restoreNow, highlightedId, setLastAnchorId } = useScrollRestoration({
    storageKey: 'admin:users',
    isReady: !isLoading && Boolean(cachedBundle),
  });

  const { markLocalSave } = useModalSafeCmsSync({
    isBusy: isModalOpen || Boolean(confirmModal?.isOpen) || isSaving || isUpdatingStatus,
    onSync: () => refetch(true),
    captureNow,
    restoreNow,
  });

  const pendingRevealUserIdRef = useRef<number | null>(null);

  const bundle: UsersBundle = cachedBundle ?? { users: [], me: null };
  const bundleRef = useRef<UsersBundle>(bundle);
  bundleRef.current = bundle;

  const { users, me: currentUser } = bundle;

  useEffect(() => {
    if (error) {
      showToast(error.message || 'Failed to load users', 'error');
    }
  }, [error, showToast]);

  // Reset showPassword when modal closes or opens
  useEffect(() => {
    if (!isModalOpen) setShowPassword(false);
  }, [isModalOpen]);

  const handleDelete = (userToDelete: User) => {
    captureNow();
    triggerDelete(
      `${userToDelete.first_name} ${userToDelete.last_name}`,
      async () => {
        try {
          await userApi.deleteUser(userToDelete.id);
          markLocalSave();
          revalidateCacheByPrefix('admin:users');
          showToast('User deleted successfully', 'success');
          restoreNow();
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Failed to delete user';
          showToast(message, 'error');
          await refetch(true);
        }
      },
      () => {
        pendingRevealUserIdRef.current = userToDelete.id;
        setLastAnchorId(String(userToDelete.id));
        mutate({
          ...bundleRef.current,
          users: [...bundleRef.current.users, userToDelete].sort((a, b) => a.id - b.id),
        });
        showToast('User deletion undone', 'success');
      },
    );
    // Optimistic removal
    mutate({
      ...bundleRef.current,
      users: bundleRef.current.users.filter((u) => u.id !== userToDelete.id),
    });
  };

  const handleSaveUser = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    const saveToastId = `user-save-${editingUser?.id ?? 'new'}-${Date.now()}`;

    const form = e.currentTarget;
    const data: Partial<User> & { password?: string } = {
      first_name: (form.querySelector('[name=first_name]') as HTMLInputElement).value,
      last_name: (form.querySelector('[name=last_name]') as HTMLInputElement).value,
      email: (form.querySelector('[name=email]') as HTMLInputElement).value,
      username: (form.querySelector('[name=username]') as HTMLInputElement).value,
      is_active: (form.querySelector('[name=is_active_checkbox]') as HTMLInputElement).checked,
    };

    const pwd = (form.querySelector('[name=password]') as HTMLInputElement).value;
    if (pwd) data.password = pwd;
    const avatarFile = (form.querySelector('[name=avatar]') as HTMLInputElement).files?.[0];
    upsertToast(saveToastId, `Saving user "${data.username || data.email}"...`, 'loading');

    try {
      captureNow();
      let savedUser: User;
      if (editingUser) {
        savedUser = await userApi.updateUser(editingUser.id, data);
      } else {
        savedUser = await userApi.createUser(data);
        setEditingUser(savedUser);
      }

      if (avatarFile) {
        removeToast(saveToastId);
        const compressedAvatar = await compressUploadImageIfNeeded(avatarFile);
        const formData = new FormData();
        formData.append('avatar', compressedAvatar);
        await enqueueUploadJob({
          module: 'users',
          endpoint: `/users/${savedUser.id}/upload_avatar/`,
          method: 'POST',
          formData,
          label: `avatar for "${savedUser.username}"`,
          revalidatePrefixes: ['admin:users', 'admin:dashboard'],
          onSuccess: async () => {
            markLocalSave();
            await refetch(true);
          },
          onError: () => {
            void refetch(true);
          },
        });
      } else {
        updateToast(saveToastId, {
          message: `User ${editingUser ? 'updated' : 'created'} successfully`,
          type: 'success',
        });
      }

      pendingRevealUserIdRef.current = savedUser.id;
      setLastAnchorId(String(savedUser.id));
      markLocalSave();
      revalidateCacheByPrefix('admin:users');
      setIsModalOpen(false);
      await refetch(true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'An error occurred while saving user';
      updateToast(saveToastId, { message, type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const debouncedSearch = useDebounce(searchQuery, 400);

  const filtered = useMemo(() => {
    if (!debouncedSearch) return users;
    const q = debouncedSearch.toLowerCase();
    return users.filter(
      (u) =>
        u.first_name.toLowerCase().includes(q) ||
        u.last_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q),
    );
  }, [users, debouncedSearch]);

  const {
    currentPage,
    totalPages,
    pageSize,
    totalItems,
    paginatedItems: paginatedUsers,
    setPage,
    setPageSize,
  } = usePagination<User>({
    items: filtered,
    pageSize: 10,
    storageKey: 'jrmsu_admin_users_page_size',
    pageStorageKey: 'admin:users:page',
  });

  // Reset to page 1 when search query changes (mount-guarded)
  const prevSearchRef = useRef(debouncedSearch);
  useEffect(() => {
    if (prevSearchRef.current === debouncedSearch) return;
    prevSearchRef.current = debouncedSearch;
    setPage(1);
  }, [debouncedSearch, setPage]);

  // Reveal newly created/updated/toggled user on its pagination page and restore scroll anchor
  useEffect(() => {
    const targetId = pendingRevealUserIdRef.current;
    if (targetId === null) return;
    const idx = filtered.findIndex((u) => u.id === targetId);
    pendingRevealUserIdRef.current = null;
    if (idx >= 0) {
      const targetPage = findPageForItemIndex(idx, pageSize);
      if (targetPage !== currentPage) {
        setPage(targetPage);
      }
      restoreNow(String(targetId));
    } else {
      restoreNow();
    }
  }, [filtered, pageSize, currentPage, setPage, restoreNow]);

  const loading = isLoading && !cachedBundle;

  return (
    <>
      <div className="admin-content__header">
        <h1>User Management</h1>
        <p>Manage administrative accounts for the library portal.</p>
      </div>

      <div className="admin-metrics">
        <MetricCard
          label="Total Admins"
          value={users.length}
          icon={<Users size={22} />}
          variant="blue"
        />
        <MetricCard
          label="Active Accounts"
          value={users.filter((u) => u.is_active).length}
          icon={<CheckCircle size={22} />}
          variant="green"
        />
      </div>

      <div className="admin-table-wrapper">
        <div className="admin-table-toolbar">
          <div className="admin-table-toolbar__search">
            <Search size={16} style={{ color: 'var(--color-gray-400)', flexShrink: 0 }} />
            <input
              type="text"
              placeholder="Search users..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className="admin-table-toolbar__actions">
            <button
              className="admin-btn admin-btn--primary cursor-pointer"
              onClick={() => { setEditingUser(null); setIsModalOpen(true); }}
            >
              <Plus size={16} />
              Add Admin
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading users...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No users found.</div>
        ) : (
          <div className="admin-table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Connection</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {paginatedUsers.map((user) => (
                  <tr
                    key={user.id}
                    data-cache-anchor-id={String(user.id)}
                    className={highlightedId === String(user.id) ? 'bg-blue-50/70 transition-colors' : undefined}
                  >
                    <td style={{ fontWeight: 500, color: 'var(--color-gray-900)' }}>
                      {user.first_name} {user.last_name}
                    </td>
                    <td>@{user.username}</td>
                    <td>{user.email}</td>
                    <td>
                      <div className="flex items-center gap-1">
                        <ShieldAlert size={14} className="text-blue-600" />
                        <span className="text-blue-700 font-medium text-xs">Admin</span>
                      </div>
                    </td>
                    <td>
                      <span className={`admin-badge ${user.is_active ? 'admin-badge--success' : 'admin-badge--danger'}`}>
                        {user.is_active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td>
                      <span className={`admin-badge ${user.is_online ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                        {user.is_online ? 'Online' : 'Offline'}
                      </span>
                    </td>
                    <td>
                      <div className="admin-table__actions">
                        <button
                          className="admin-btn admin-btn--icon"
                          aria-label={user.is_active ? 'Suspend User' : 'Activate User'}
                          title={user.id === currentUser?.id ? 'Cannot suspend own account' : (user.is_terminal_created ? 'Cannot suspend Terminal-Created Admin' : (user.is_active ? 'Suspend User' : 'Activate User'))}
                          disabled={user.id === currentUser?.id || user.is_terminal_created}
                          style={{ opacity: (user.id === currentUser?.id || user.is_terminal_created) ? 0.3 : 1, cursor: (user.id === currentUser?.id || user.is_terminal_created) ? 'not-allowed' : 'pointer' }}
                          onClick={() => {
                            if (user.id === currentUser?.id) return;
                            setConfirmModal({
                              isOpen: true,
                              title: user.is_active ? 'Suspend User' : 'Activate User',
                              message: `Are you sure you want to ${user.is_active ? 'suspend' : 'activate'} this user?`,
                              onConfirm: async () => {
                                setIsUpdatingStatus(true);
                                try {
                                  captureNow();
                                  pendingRevealUserIdRef.current = user.id;
                                  setLastAnchorId(String(user.id));
                                  await userApi.updateUser(user.id, { is_active: !user.is_active });
                                  markLocalSave();
                                  revalidateCacheByPrefix('admin:users');
                                  showToast(`User ${user.is_active ? 'suspended' : 'activated'} successfully`, 'success');
                                  await refetch(true);
                                } catch (e: unknown) {
                                  pendingRevealUserIdRef.current = null;
                                  const message = e instanceof Error ? e.message : 'Error updating user status';
                                  showToast(message, 'error');
                                } finally {
                                  setIsUpdatingStatus(false);
                                }
                              },
                            });
                          }}
                        >
                          <ShieldAlert size={15} className={user.is_active ? 'text-orange-500' : 'text-green-500'} />
                        </button>
                        <button
                          className="admin-btn admin-btn--icon"
                          aria-label="Force Logout"
                          title="Force Logout User"
                          onClick={() => {
                            setConfirmModal({
                              isOpen: true,
                              title: 'Force Logout',
                              message: `Are you sure you want to force logout ${user.first_name}? They will be immediately disconnected.`,
                              onConfirm: async () => {
                                setIsUpdatingStatus(true);
                                try {
                                  captureNow();
                                  pendingRevealUserIdRef.current = user.id;
                                  setLastAnchorId(String(user.id));
                                  await userApi.forceLogout(user.id);
                                  markLocalSave();
                                  revalidateCacheByPrefix('admin:users');
                                  showToast('User has been forced logged out', 'success');
                                  await refetch(true);
                                } catch (e: unknown) {
                                  pendingRevealUserIdRef.current = null;
                                  const message = e instanceof Error ? e.message : 'Failed to force logout';
                                  showToast(message, 'error');
                                } finally {
                                  setIsUpdatingStatus(false);
                                }
                              },
                            });
                          }}
                        >
                          <LogOut size={15} className="text-gray-600 hover:text-red-600" />
                        </button>
                        <button
                          className="admin-btn admin-btn--icon"
                          aria-label="Edit"
                          title="Edit User"
                          onClick={() => { setEditingUser(user); setIsModalOpen(true); }}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="admin-btn admin-btn--icon"
                          aria-label="Delete"
                          title={user.id === currentUser?.id ? 'Cannot delete own account' : (user.is_terminal_created ? 'Cannot delete Terminal-Created Admin' : 'Delete User')}
                          disabled={user.id === currentUser?.id || user.is_terminal_created}
                          style={{ color: 'var(--color-red-600)', opacity: (user.id === currentUser?.id || user.is_terminal_created) ? 0.3 : 1, cursor: (user.id === currentUser?.id || user.is_terminal_created) ? 'not-allowed' : 'pointer' }}
                          onClick={() => handleDelete(user)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {totalItems > 0 && (
              <Pagination
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={setPage}
                totalItems={totalItems}
                itemsPerPage={pageSize}
                onPageSizeChange={setPageSize}
                pageSizeOptions={PAGE_SIZE_OPTIONS}
              />
            )}
          </div>
        )}
      </div>

      {isModalOpen && createPortal(
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 backdrop-blur-sm animate-modal-overlay z-[9999]">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh] animate-modal-card">
            <div className="p-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h2 className="font-bold text-gray-900">
                {editingUser ? 'Edit Admin User' : 'Create New Admin'}
              </h2>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => { if (!isSaving) setIsModalOpen(false); }}
                className="text-gray-400 hover:text-gray-600 disabled:opacity-40 cursor-pointer transition"
              >
                ×
              </button>
            </div>
            <div className="p-6 overflow-y-auto">
              <form id="user-form" onSubmit={handleSaveUser} className="space-y-4">
                <div className="flex flex-col items-center mb-4">
                  <div className="relative group w-20 h-20 rounded-full bg-gray-100 flex items-center justify-center border-2 border-dashed border-gray-300 overflow-hidden hover:border-navy transition-colors">
                    <Users size={24} className="text-gray-400" />
                    {editingUser?.avatar_url && (
                      <img src={getImageUrl(editingUser.avatar_url)} alt="Avatar" className="absolute inset-0 w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                    )}
                    <label className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer">
                      <span className="text-[10px] text-white font-bold text-center px-1">Upload<br />Picture</span>
                      <input
                        type="file"
                        name="avatar"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            const url = URL.createObjectURL(file);
                            const img = e.currentTarget.parentElement?.previousElementSibling;
                            if (img && img.tagName === 'IMG') (img as HTMLImageElement).src = url;
                            else if (img) {
                              const newImg = document.createElement('img');
                              newImg.src = url;
                              newImg.className = 'w-full h-full object-cover';
                              img.replaceWith(newImg);
                            }
                          }
                        }}
                      />
                    </label>
                  </div>
                  <p className="text-xs text-gray-500 mt-2">Profile Picture (Optional)</p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">First Name</label>
                    <input required defaultValue={editingUser?.first_name} name="first_name" type="text" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">Last Name</label>
                    <input required defaultValue={editingUser?.last_name} name="last_name" type="text" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Email Address</label>
                  <input required defaultValue={editingUser?.email} name="email" type="email" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy" />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Username</label>
                  <input required defaultValue={editingUser?.username} name="username" type="text" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy" />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    Password {editingUser && '(Leave blank to keep current)'}
                  </label>
                  <div className="relative">
                    <input
                      required={!editingUser}
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy pr-10"
                      placeholder={editingUser ? '••••••••' : ''}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 focus:outline-none"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <div className="mt-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                    <p className="text-xs font-semibold text-blue-800 mb-1">Password Requirements:</p>
                    <ul className="text-xs text-blue-700 space-y-0.5 list-disc list-inside">
                      <li>At least 10 characters</li>
                      <li>At least 1 uppercase letter (A-Z)</li>
                      <li>At least 1 lowercase letter (a-z)</li>
                      <li>At least 1 number (0-9)</li>
                      <li>At least 1 special character (!@#$%^&*)</li>
                    </ul>
                  </div>
                </div>

                <div className="pt-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      name="is_active_checkbox"
                      defaultChecked={editingUser ? editingUser.is_active : true}
                      className="w-4 h-4 text-navy rounded focus:ring-navy"
                    />
                    <span className="text-sm font-medium text-gray-700">Account is Active</span>
                  </label>
                </div>
              </form>
            </div>
            <div className="p-4 border-t border-gray-100 flex justify-end gap-2 bg-gray-50/50 mt-auto">
              <button
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition"
                disabled={isSaving}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="user-form"
                disabled={isSaving}
                className="px-4 py-2 text-sm font-medium text-white bg-navy hover:bg-navy-dark rounded-lg shadow-sm transition flex items-center gap-2"
              >
                {isSaving ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : null}
                {editingUser ? 'Update Admin' : 'Create Admin'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <UndoDeleteToast
        undoState={undoState}
        onUndo={cancelDelete}
        onExecuteNow={executeNow}
      />

      <ConfirmModal
        isOpen={!!confirmModal}
        title={confirmModal?.title || ''}
        message={confirmModal?.message || ''}
        onConfirm={() => confirmModal?.onConfirm()}
        onCancel={() => setConfirmModal(null)}
      />
    </>
  );
}
