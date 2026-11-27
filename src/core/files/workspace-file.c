#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define LIMIT (256 * 1024)

static int same_root(int fd, const char *path, const struct stat *approved) {
    struct stat current;
    if (fstat(fd, &current) || current.st_dev != approved->st_dev ||
        current.st_ino != approved->st_ino || lstat(path, &current)) return 0;
    return S_ISDIR(current.st_mode) && current.st_dev == approved->st_dev &&
        current.st_ino == approved->st_ino;
}

static ssize_t read_bounded(int fd, unsigned char *buffer) {
    size_t size = 0;
    while (size <= LIMIT) {
        ssize_t count = read(fd, buffer + size, LIMIT + 1 - size);
        if (count == 0) return (ssize_t)size;
        if (count < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        size += (size_t)count;
    }
    return -1;
}

static int write_all(int fd, const unsigned char *buffer, size_t size) {
    while (size) {
        ssize_t count = write(fd, buffer, size);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return -1;
        buffer += count;
        size -= (size_t)count;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 9) return 1;
    const char *action = argv[1], *root = argv[2], *name = argv[8];
    if (!*name || name[0] == '.' || strchr(name, '/') || strchr(name, '\\')) return 1;
    struct stat approved = {
        .st_dev = (dev_t)strtoull(argv[3], NULL, 10),
        .st_ino = (ino_t)strtoull(argv[4], NULL, 10)
    };
    int dir = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir < 0 || !same_root(dir, root, &approved)) return 1;
    unsigned char buffer[LIMIT + 1];
    if (!strcmp(action, "read")) {
        struct stat listed, before, after;
        if (fstatat(dir, name, &listed, AT_SYMLINK_NOFOLLOW) ||
            !S_ISREG(listed.st_mode) || listed.st_nlink != 1) return 1;
        int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0 || fstat(fd, &before) || !S_ISREG(before.st_mode) ||
            before.st_ino != listed.st_ino || before.st_dev != listed.st_dev ||
            before.st_nlink != 1 || before.st_size > LIMIT) return 1;
        ssize_t size = read_bounded(fd, buffer);
        if (size < 0 || fstat(fd, &after) || after.st_nlink != 1 ||
            before.st_size != after.st_size ||
            before.st_mtimespec.tv_sec != after.st_mtimespec.tv_sec ||
            before.st_mtimespec.tv_nsec != after.st_mtimespec.tv_nsec ||
            fstatat(dir, name, &listed, AT_SYMLINK_NOFOLLOW) ||
            after.st_ino != listed.st_ino || after.st_dev != listed.st_dev || listed.st_nlink != 1 ||
            !same_root(dir, root, &approved)) return 1;
        return write_all(STDOUT_FILENO, buffer, (size_t)size) != 0;
    }
    if (strcmp(action, "create")) return 1;
    ssize_t size = read_bounded(STDIN_FILENO, buffer);
    if (size < 0) return 1;
    const char *staging = argv[5];
    struct stat staging_identity = {
        .st_dev = (dev_t)strtoull(argv[6], NULL, 10),
        .st_ino = (ino_t)strtoull(argv[7], NULL, 10)
    };
    int stage = open(staging, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (stage < 0 || !same_root(stage, staging, &staging_identity) ||
        staging_identity.st_dev != approved.st_dev) return 1;
    char temp[64];
    snprintf(temp, sizeof(temp), ".chatlocal-%08x%08x%08x", arc4random(), arc4random(), arc4random());
    int fd = openat(stage, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return 1;
    struct stat pinned, named;
    int success = !write_all(fd, buffer, (size_t)size) && !fsync(fd) &&
        !fstat(fd, &pinned) && !fstatat(stage, temp, &named, AT_SYMLINK_NOFOLLOW) &&
        pinned.st_ino == named.st_ino && pinned.st_dev == named.st_dev && named.st_nlink == 1 &&
        same_root(stage, staging, &staging_identity) && same_root(dir, root, &approved);
    int result = 1;
    if (success) {
        if (!renameatx_np(stage, temp, dir, name, RENAME_EXCL)) result = 0;
        else if (errno == EEXIST) result = 2;
    }
    if (result) unlinkat(stage, temp, 0);
    close(fd);
    return result;
}
