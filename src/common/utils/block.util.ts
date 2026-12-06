import { IsNull, Repository } from 'typeorm';
import { User } from '../../entities/user.entity';

/**
 * Kullanıcının engellediği ve kullanıcıyı engelleyen tüm kullanıcı ID'lerini çift yönlü döner.
 */
export async function getMutuallyBlockedUserIds(
  userRepository: Repository<User>,
  currentUserId?: string | null,
): Promise<Set<string>> {
  const blockedSet = new Set<string>();
  if (!currentUserId) return blockedSet;

  const [currentUser, blockers] = await Promise.all([
    userRepository.findOne({
      where: { id: currentUserId, deletedAt: IsNull() },
      select: ['id', 'blockedUsers'],
    }),
    userRepository
      .createQueryBuilder('u')
      .where(':userId = ANY(u.blockedUsers)', { userId: currentUserId })
      .andWhere('u.deletedAt IS NULL')
      .select(['u.id'])
      .getMany(),
  ]);

  for (const id of currentUser?.blockedUsers || []) {
    blockedSet.add(id);
  }
  for (const blocker of blockers) {
    blockedSet.add(blocker.id);
  }

  return blockedSet;
}
