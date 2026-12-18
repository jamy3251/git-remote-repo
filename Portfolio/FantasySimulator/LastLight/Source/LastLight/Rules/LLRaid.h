#pragma once
#include "CoreMinimal.h"

enum class ELLSpider : uint8 { Loose, Bound, Fled };          // 길에 그대로 있다, 묶였다, 달아났다
enum class ELLPorter : uint8 { Out, WithMe, WithBoran, Safe, Faded };   // Faded: 방울이 멀어졌다. 죽은 게 아니라 아직 어둠 속이다

/**
 * G3 수레거미. 액터와 시간을 모른다(방울이 울리는 시간만 초로 받는다).
 * 바퀴 여덟 개를 갈고리로 하나씩 멈춘다. 넷째 바퀴가 멈추면 반대쪽 어둠에서 두 방울이 울린다.
 * 보란은 하나뿐이다. 내 곁에 두면 거미를 같이 잡고, 방울로 보내면 한 사람을 데려온다.
 */
class FLLRaid
{
public:
	static constexpr int32 Wheels = 8, BellsAt = 4, BoranHurtAt = 2;
	static constexpr float BellFor = 100;                     // 이만큼 지나면 아무도 안 간 방울은 멀어진다

	struct FPorter { FString Who; ELLPorter State = ELLPorter::Out; bool bByBoran = false; };

	FLLRaid() { Porters.Add({TEXT("yeonho")}); Porters.Add({TEXT("pau")}); }

	bool Hook();                         // 바퀴 하나를 멈춘다
	bool Flee();                         // 아무도 붙잡지 않으면 달아난다
	void Tick(float Dt);
	bool Send(int32 I);                  // 보란을 I 의 방울로 보낸다
	bool Recall();                       // 아직 아무도 못 만났으면 돌아오게 한다
	bool Reach(int32 I, bool bBoran);    // 손을 잡았다. 이제 따라온다
	bool Settle(int32 I);                // 켜진 등 밑이나 주점에 앉혔다
	void Hit(bool bBlocked);             // 거미 다리에 맞았다. 보란이 막으면 보란이 맞는다
	void Home();                         // 주점으로 돌아왔다
	void Fall();                         // 쓰러져 업혀 왔다

	bool BellsOn() const { return bBells && BellLeft > 0; }
	bool BoranFree() const { return Boran < 0; }
	bool BoranHurt() const { return BoranHits >= BoranHurtAt; }
	bool IsSafe(const FString& Who) const;
	int32 SavedCount() const;
	FString Summary() const;

	ELLSpider Spider = ELLSpider::Loose;
	int32 Stopped = 0, Knocks = 0, BoranHits = 0, Boran = -1;
	bool bBells = false, bOver = false;
	float BellLeft = 0;
	TArray<FPorter> Porters;
	TFunction<void(const FString&, const FString&)> OnLog;

	static const TCHAR* Name(ELLSpider S);
	static const TCHAR* Name(ELLPorter P);

private:
	void Log(const FString& K, const FString& D = FString()) { if (OnLog) OnLog(K, D); }
	void FadeOut();
};
